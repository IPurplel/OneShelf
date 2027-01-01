"""Core-owned HTTP client for source traffic (Master §9.3, §11). Plugins never get a client.

- DNS goes through PolicyResolver: every answer is validated and the validated address is what the
  connection uses (no second lookup → no DNS rebinding window).
- Redirects are followed manually with full policy re-checks per hop.
- A connection is kept for the next request, so a page is not paid for with a new DNS lookup, TCP and TLS
  handshake each time. A kept connection leads to an address that was validated when it was opened.
- No environment proxies, no automatic cookie storage, bounded bodies.
"""
from __future__ import annotations

import asyncio
import socket
import time
from collections.abc import Callable
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass, field
from functools import partial
from pathlib import Path
from urllib.parse import urljoin, urlsplit, urlunsplit

import aiohttp
from aiohttp.abc import AbstractResolver
from multidict import CIMultiDict

from oneshelf.net.policy import BlockedDestination, DisallowedTarget, EgressPolicy, Target

__all__ = ["BlockedDestination", "DisallowedTarget", "HttpClient", "HttpResponse", "ResponseTooLarge", "TooManyRedirects",
           "FetchFailed", "StreamedResponse"]

DEFAULT_MAX_BYTES = 64 * 1024**2
DEFAULT_MAX_REDIRECTS = 5
USER_AGENT = "OneShelf/0.1 (+self-hosted personal library)"
REDIRECT_STATUSES = {301, 302, 303, 307, 308}

# An idle connection is kept this long. aiohttp's 15 s was shorter than the pause between two chapters, so
# every such pause ended in a new handshake. A server that wants it back sooner closes it, which is noticed.
KEEPALIVE_SECONDS = 120.0
# How long the validated addresses of a host are used again for new connections. A lookup of a name whose own
# lifetime is short was seen to take 0.6 to 0.8 s after every pause (MangaDex). Forgotten at once when none
# of them can be reached.
DNS_CACHE_SECONDS = 600
# A path that silently died (a router that dropped it, a changed network) is found out in about this long,
# instead of when the read timeout runs out.
DEAD_PEER_SECONDS = 15
# The rest of a redirect's body is worth reading only when it is small and already on its way: it keeps the
# connection for the next hop.
REDIRECT_BODY_BYTES = 64 * 1024
REDIRECT_BODY_SECONDS = 0.25
# A body held in memory (a page, an image) that has begun must keep arriving. Its source may be asked for one
# thing at a time, so a stuck answer holds up everything else the person wants from it.
BODY_STALL_FRACTION = 0.5        # of the read timeout, which still applies in full to the first byte
BODY_MIN_RATE = 4 * 1024         # bytes per second, on average, once the read timeout has passed


class TooManyRedirects(RuntimeError):
    pass


class ResponseTooLarge(RuntimeError):
    pass


class FetchFailed(RuntimeError):
    """Transport-level failure (timeout, reset, TLS, DNS failure)."""


@dataclass
class HttpResponse:
    url: str
    status: int
    headers: CIMultiDict
    body: bytes
    redirects: list[str] = field(default_factory=list)


@dataclass
class StreamedResponse:
    """A response whose body went to a file: what was written, and whether it continued the file."""
    url: str
    status: int
    headers: CIMultiDict
    redirects: list[str]
    bytes_written: int
    resumed: bool
    total: int | None


class PolicyResolver(AbstractResolver):
    def __init__(self, policy: EgressPolicy, backend) -> None:
        self.policy = policy
        self.backend = backend

    async def resolve(self, host: str, port: int = 0, family: int = socket.AF_INET):
        results = await self.backend.resolve(host, port, family)
        self.policy.check_resolved(host, [r["host"] for r in results])
        return results

    async def close(self) -> None:
        await self.backend.close()


class _ConnectionLost(aiohttp.ClientConnectionError):
    """The connection ended before an answer. Its own type, so that aiohttp does not ask again by itself."""


async def _report_lost_connection(request: aiohttp.ClientRequest, handler) -> aiohttp.ClientResponse:
    """aiohttp repeats a GET after any lost connection, a brand-new one included: a host in trouble was then
    asked twice for every request the governor allowed. Whether to repeat is decided in `_request`."""
    try:
        return await handler(request)
    except aiohttp.ClientConnectorError:
        raise
    except (aiohttp.ClientOSError, aiohttp.ServerDisconnectedError) as exc:
        raise _ConnectionLost(str(exc)) from exc


async def _note_reused(_session, context, _params) -> None:
    context.trace_request_ctx["reused"] = True


def _connection_tracing() -> aiohttp.TraceConfig:
    tracing = aiohttp.TraceConfig()
    tracing.on_connection_reuseconn.append(_note_reused)
    return tracing


def _open_socket(addr_info, *, dead_after: float = DEAD_PEER_SECONDS) -> socket.socket:
    """A socket whose dead peer is noticed, also while it waits in the pool."""
    family, kind, proto, _name, _address = addr_info
    sock = socket.socket(family, kind, proto)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
    for option, value in (("TCP_KEEPIDLE", 30), ("TCP_KEEPINTVL", 5), ("TCP_KEEPCNT", 3),
                          ("TCP_USER_TIMEOUT", int(dead_after * 1000))):
        if hasattr(socket, option):         # not every platform has them all
            sock.setsockopt(socket.IPPROTO_TCP, getattr(socket, option), value)
    return sock


def _find_cause(exc: BaseException, kind: type) -> BaseException | None:
    seen = set()
    while exc is not None and id(exc) not in seen:
        if isinstance(exc, kind):
            return exc
        seen.add(id(exc))
        exc = exc.__cause__ or exc.__context__
    return None


CookieProvider = Callable[[Target], str | None]


class HttpClient:
    def __init__(self, policy: EgressPolicy, *, resolver_backend=None, connect_timeout: float = 10,
                 read_timeout: float = 30) -> None:
        self.policy = policy
        self._backend = resolver_backend
        self._timeout = aiohttp.ClientTimeout(total=None, connect=connect_timeout, sock_read=read_timeout)
        self._session: aiohttp.ClientSession | None = None

    async def __aenter__(self) -> HttpClient:
        backend = self._backend or aiohttp.ThreadedResolver()
        # Never shorter than the time a package allows for connecting: the option covers that phase too.
        open_socket = partial(_open_socket, dead_after=max(DEAD_PEER_SECONDS, self._timeout.connect))
        # The cache sits behind PolicyResolver: it only ever holds answers that passed the policy, and the
        # policy of a client never changes. Using one again asks nobody, so a name cannot be re-pointed at a
        # private address in between.
        connector = aiohttp.TCPConnector(resolver=PolicyResolver(self.policy, backend), limit=16,
                                         use_dns_cache=True, ttl_dns_cache=DNS_CACHE_SECONDS,
                                         keepalive_timeout=KEEPALIVE_SECONDS, socket_factory=open_socket)
        self._session = aiohttp.ClientSession(
            connector=connector, trust_env=False, cookie_jar=aiohttp.DummyCookieJar(), timeout=self._timeout,
            middlewares=(_report_lost_connection,), trace_configs=[_connection_tracing()],
        )
        return self

    async def __aexit__(self, *exc) -> None:
        if self._session is not None:
            await self._session.close()
            self._session = None

    async def _request(self, method: str, target: Target, headers: dict[str, str],
                       data: dict[str, str] | None) -> aiohttp.ClientResponse:
        """One request. A GET is sent once more only when a *kept* connection turned out to be closed: the
        server had let it go, so it is the same request under the same lease, not a second one."""
        for attempt in (1, 2):
            connection = {"reused": False}
            try:
                return await self._session.request(method, target.url, headers=headers, data=data,
                                                   allow_redirects=False, trace_request_ctx=connection)
            except _ConnectionLost as exc:
                if attempt == 1 and method == "GET" and connection["reused"]:
                    continue
                raise exc.__cause__ from None
            except (aiohttp.ClientConnectorError, aiohttp.ConnectionTimeoutError):
                self._forget_addresses(target)
                raise
        raise AssertionError("unreachable")  # pragma: no cover

    def _forget_addresses(self, target: Target) -> None:
        """None of the host's addresses could be reached: the next request looks them up again."""
        self._session.connector.clear_dns_cache(target.host, target.port)

    @asynccontextmanager
    async def _final_response(self, url: str, *, method: str, headers: dict[str, str] | None,
                              data: dict[str, str] | None, max_redirects: int,
                              cookie_provider: CookieProvider | None):
        """The response at the end of the redirect chain, every hop re-checked against the policy.

        The connection is released when the caller is done, and closed outright if anything went wrong while
        it was in use, so an abandoned read never leaks a socket (I-109).
        """
        if self._session is None:
            raise RuntimeError("HttpClient must be used as an async context manager")
        redirects: list[str] = []
        current, current_method, current_data = url, method, data
        with _transport_errors():
            for _hop in range(max_redirects + 1):
                target = self.policy.check_url(current)
                request_headers = {"User-Agent": USER_AGENT, **(headers or {})}
                cookie = cookie_provider(target) if cookie_provider else None
                if cookie:
                    request_headers["Cookie"] = cookie
                resp = await self._request(current_method, target, request_headers, current_data)
                location = resp.headers.get("Location")
                if resp.status in REDIRECT_STATUSES and location:
                    await _finish_redirect(resp)
                    redirects.append(current)
                    current = secure_redirect(self.policy, current, urljoin(current, location))
                    if resp.status == 303 or (resp.status in (301, 302) and current_method == "POST"):
                        current_method, current_data = "GET", None
                    continue
                try:
                    yield resp, current, redirects
                except BaseException:
                    resp.close()
                    raise
                else:
                    resp.release()
                return
        raise TooManyRedirects(f"more than {max_redirects} redirects")

    async def fetch(
        self,
        url: str,
        *,
        method: str = "GET",
        headers: dict[str, str] | None = None,
        data: dict[str, str] | None = None,
        max_bytes: int = DEFAULT_MAX_BYTES,
        max_redirects: int = DEFAULT_MAX_REDIRECTS,
        cookie_provider: CookieProvider | None = None,
    ) -> HttpResponse:
        """A small response held in memory (pages, recipes, covers). Large files use `stream_to`."""
        async with self._final_response(url, method=method, headers=headers, data=data,
                                        max_redirects=max_redirects, cookie_provider=cookie_provider) as (resp, final,
                                                                                                         redirects):
            with _transport_errors():
                body = await self._read_body(resp, max_bytes)
            return HttpResponse(url=final, status=resp.status, headers=CIMultiDict(resp.headers), body=bytes(body),
                                redirects=redirects)

    async def _read_body(self, resp: aiohttp.ClientResponse, max_bytes: int) -> bytearray:
        grace = self._timeout.sock_read
        stall = grace * BODY_STALL_FRACTION
        body = bytearray()
        started = time.monotonic()
        while True:
            try:
                async with asyncio.timeout(stall):
                    chunk = await resp.content.read(64 * 1024)
            except TimeoutError as exc:
                raise FetchFailed(f"the answer stopped arriving for {stall:g} s after {len(body)} bytes") from exc
            if not chunk:
                return body
            body.extend(chunk)
            if len(body) > max_bytes:
                raise ResponseTooLarge(f"response exceeds {max_bytes} bytes")
            elapsed = time.monotonic() - started
            if elapsed > grace + len(body) / BODY_MIN_RATE:
                raise FetchFailed(f"the answer is arriving too slowly: {len(body)} bytes in {elapsed:.0f} s")

    async def stream_to(
        self,
        url: str,
        path: str | Path,
        *,
        resume_from: int = 0,
        validator: str | None = None,
        headers: dict[str, str] | None = None,
        max_bytes: int = DEFAULT_MAX_BYTES,
        max_redirects: int = DEFAULT_MAX_REDIRECTS,
        cookie_provider: CookieProvider | None = None,
    ) -> StreamedResponse:
        """Write a response body to `path` in chunks, never holding it in memory (Master §16, §56; I-101).

        With `resume_from` and the stored `validator`, asks for the rest with Range/If-Range and appends only
        when the server answers 206 for exactly that offset and the same version. A changed version, a full
        answer or "range not satisfiable" starts the file over, so two versions are never spliced (§16.4,
        I-97). Only a 200 or a matching 206 writes anything.
        """
        path = Path(path)
        resume = bool(resume_from and validator and path.is_file() and path.stat().st_size == resume_from)
        for asking_for_rest in ((True, False) if resume else (False,)):
            request_headers = dict(headers or {})
            if asking_for_rest:
                request_headers.update({"Range": f"bytes={resume_from}-", "If-Range": validator})
            async with self._final_response(url, method="GET", headers=request_headers, data=None,
                                            max_redirects=max_redirects,
                                            cookie_provider=cookie_provider) as (resp, final, redirects):
                response_validator = resp.headers.get("ETag") or resp.headers.get("Last-Modified")
                appending = (asking_for_rest and resp.status == 206
                             and _range_start(resp.headers.get("Content-Range")) == resume_from
                             and response_validator in (None, validator))
                if asking_for_rest and not appending and resp.status in (206, 416):
                    continue            # not the continuation we asked for: start the file over
                written = 0
                if resp.status == 200 or appending:
                    offset = resume_from if appending else 0
                    with _transport_errors(), open(path, "ab" if appending else "wb") as handle:
                        async for chunk in resp.content.iter_chunked(64 * 1024):
                            written += len(chunk)
                            if offset + written > max_bytes:
                                raise ResponseTooLarge(f"response exceeds {max_bytes} bytes")
                            handle.write(chunk)
                return StreamedResponse(url=final, status=resp.status, headers=CIMultiDict(resp.headers),
                                        redirects=redirects, bytes_written=written, resumed=appending,
                                        total=_total_length(resp.headers, resume_from if appending else 0))
        raise AssertionError("unreachable")  # pragma: no cover


async def _finish_redirect(resp: aiohttp.ClientResponse) -> None:
    """Release a redirect's connection, for the next hop where possible: with bytes of the body still on the
    way it can only be closed, and the next hop pays for a new handshake."""
    try:
        async with asyncio.timeout(REDIRECT_BODY_SECONDS):
            left = REDIRECT_BODY_BYTES
            while left > 0 and (chunk := await resp.content.read(left)):
                left -= len(chunk)
    except (aiohttp.ClientError, TimeoutError, OSError):
        pass                    # the redirect itself was received; only its connection is given up
    except BaseException:
        resp.close()
        raise
    resp.release()              # closes the connection unless the body was read to its end


def secure_redirect(policy: EgressPolicy, previous: str, target: str) -> str:
    """Follow a same-host redirect to plain http over https instead (I-104).

    Some sites canonicalise to an http:// address on the very host just reached over https (Safahat does it
    for upper-case queries). Where the policy forbids http, that hop would be refused; asking the same host
    over https is what a browser's HTTPS-only mode does, and every policy check still runs on the result.
    Another host, an explicit port, or a policy that allows http are left exactly as the source sent them.
    """
    if policy.allow_http:
        return target
    before, after = urlsplit(previous), urlsplit(target)
    try:
        explicit_port = after.port is not None
    except ValueError:
        return target
    if (before.scheme == "https" and after.scheme == "http" and not explicit_port
            and (after.hostname or "").lower() == (before.hostname or "").lower()):
        return urlunsplit(("https", after.netloc, after.path, after.query, after.fragment))
    return target


def _range_start(content_range: str | None) -> int | None:
    try:
        return int(content_range.split(" ", 1)[1].split("-", 1)[0]) if content_range else None
    except (IndexError, ValueError):
        return None


def _total_length(headers, offset: int) -> int | None:
    content_range = headers.get("Content-Range")
    if content_range and "/" in content_range:
        total = content_range.rsplit("/", 1)[1]
        return int(total) if total.isdigit() else None
    length = headers.get("Content-Length")
    return offset + int(length) if length and length.isdigit() else None


@contextmanager
def _transport_errors():
    """Policy refusals pass through as themselves; every transport failure becomes FetchFailed."""
    try:
        yield
    except (ResponseTooLarge, DisallowedTarget, TooManyRedirects):
        raise
    except Exception as exc:
        blocked = _find_cause(exc, BlockedDestination)
        if blocked is not None:
            raise blocked from None
        if isinstance(exc, (aiohttp.ClientError, TimeoutError, OSError)):
            raise FetchFailed(f"{type(exc).__name__}: {exc}") from exc
        raise
