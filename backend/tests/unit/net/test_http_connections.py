"""How connections to a source are kept, given up and asked again: speed must never cost a policy check."""
import asyncio
import contextlib
import socket
import time

import pytest

from oneshelf.net import http
from oneshelf.net.http import BlockedDestination, FetchFailed, HttpClient
from oneshelf.net.policy import EgressPolicy
from tests.unit.net.test_policy import FakeDNS

HOST = "testsource.example"
POLICY = EgressPolicy(domains=(HOST,), allow_http=True, dev_loopback_exception=True)
OK = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"


class Site:
    """A raw HTTP/1.1 server: `answer(path, writer, nth)` writes the reply and returns False to hang up.

    `nth` counts the requests on that one connection."""

    def __init__(self, answer):
        self.answer, self.connections, self.requests = answer, 0, []

    async def __aenter__(self):
        self.server = await asyncio.start_server(self._serve, "127.0.0.1", 0)
        self.port = self.server.sockets[0].getsockname()[1]
        self.tasks = set()
        return self

    async def __aexit__(self, *exc):
        self.server.close()
        for task in self.tasks:
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)

    async def _serve(self, reader, writer):
        self.tasks.add(asyncio.current_task())
        self.connections += 1
        nth = 0
        with contextlib.suppress(asyncio.IncompleteReadError, ConnectionError, asyncio.CancelledError):
            while True:
                head = (await reader.readuntil(b"\r\n\r\n")).decode()
                nth += 1
                method, path, _ = head.split("\r\n")[0].split(" ")
                self.requests.append(f"{method} {path}")
                if await self.answer(path, writer, nth) is False:
                    break
                await writer.drain()
        writer.close()

    def url(self, path="/"):
        return f"http://{HOST}:{self.port}{path}"


def loopback():
    return FakeDNS({HOST: ["127.0.0.1"]})


async def say_ok(path, writer, nth):
    writer.write(OK)


def run(coro):
    return asyncio.run(coro)


def test_a_connection_outlives_the_pause_between_two_chapters():
    async def scenario():
        async with HttpClient(POLICY, resolver_backend=loopback()) as client:
            return client._session.connector._keepalive_timeout
    assert run(scenario()) >= 60


def test_requests_share_one_connection_and_one_lookup():
    async def scenario():
        dns = loopback()
        async with Site(say_ok) as site, HttpClient(POLICY, resolver_backend=dns) as client:
            for _ in range(3):
                assert (await client.fetch(site.url())).body == b"ok"
            return site.connections, dns.lookups
    assert run(scenario()) == (1, [HOST])


# -- addresses ----------------------------------------------------------------------------------------------

def test_a_new_connection_uses_the_address_that_was_checked_not_a_new_answer():
    """DNS rebinding: the name is re-pointed after the check. The checked address is the one used."""
    async def hang_up(path, writer, nth):
        writer.write(OK.replace(b"\r\n\r\n", b"\r\nConnection: close\r\n\r\n"))
        return False

    async def scenario():
        dns = loopback()
        async with Site(hang_up) as site, HttpClient(POLICY, resolver_backend=dns) as client:
            await client.fetch(site.url())
            dns.table[HOST] = ["10.0.0.7"]
            again = await client.fetch(site.url())
            return again.status, site.connections, dns.lookups
    assert run(scenario()) == (200, 2, [HOST])


def test_a_refused_answer_is_never_remembered_and_every_new_answer_is_checked():
    async def scenario():
        dns = FakeDNS({HOST: ["10.0.0.7"]})
        async with Site(say_ok) as site, HttpClient(POLICY, resolver_backend=dns) as client:
            for _ in range(2):
                with pytest.raises(BlockedDestination):
                    await client.fetch(site.url())
            dns.table[HOST] = ["127.0.0.1"]
            assert (await client.fetch(site.url())).status == 200
            client._session.connector.clear_dns_cache()
            client._session.connector._conns.clear()
            dns.table[HOST] = ["127.0.0.1", "192.168.1.1"]
            with pytest.raises(BlockedDestination):
                await client.fetch(site.url())
            return len(dns.lookups), site.connections
    assert run(scenario()) == (4, 1)


def test_an_address_that_cannot_be_reached_is_looked_up_again_next_time():
    async def scenario():
        with socket.socket() as probe:              # a port nobody listens on
            probe.bind(("127.0.0.1", 0))
            closed = probe.getsockname()[1]
        dns = loopback()
        async with HttpClient(POLICY, resolver_backend=dns) as client:
            for _ in range(2):
                with pytest.raises(FetchFailed):
                    await client.fetch(f"http://{HOST}:{closed}/")
        return dns.lookups
    assert run(scenario()) == [HOST, HOST]


# -- asking again -------------------------------------------------------------------------------------------

async def hang_up_when_reused(path, writer, nth):
    if nth > 1:
        return False
    writer.write(OK)


def test_a_get_is_repeated_once_when_the_kept_connection_was_already_closed():
    async def scenario():
        async with Site(hang_up_when_reused) as site, HttpClient(POLICY, resolver_backend=loopback()) as client:
            await client.fetch(site.url("/a"))
            assert (await client.fetch(site.url("/b"))).status == 200
            return site.requests, site.connections
    assert run(scenario()) == (["GET /a", "GET /b", "GET /b"], 2)


def test_a_post_is_never_repeated():
    async def scenario():
        async with Site(hang_up_when_reused) as site, HttpClient(POLICY, resolver_backend=loopback()) as client:
            await client.fetch(site.url("/a"))
            with pytest.raises(FetchFailed, match="ServerDisconnectedError"):
                await client.fetch(site.url("/b"), method="POST", data={})
            return site.requests
    assert run(scenario()) == ["GET /a", "POST /b"]


def test_a_new_connection_that_fails_is_not_asked_twice():
    """The governor counted one request, so the host sees one."""
    async def hang_up(path, writer, nth):
        return False

    async def scenario():
        async with Site(hang_up) as site, HttpClient(POLICY, resolver_backend=loopback()) as client:
            with pytest.raises(FetchFailed, match="ServerDisconnectedError"):
                await client.fetch(site.url())
            return site.requests
    assert run(scenario()) == ["GET /"]


# -- redirects ----------------------------------------------------------------------------------------------

def test_a_redirect_whose_body_arrives_late_keeps_its_connection():
    async def answer(path, writer, nth):
        if path == "/image":
            writer.write(OK)
            return
        writer.write(b"HTTP/1.1 302 Found\r\nLocation: /image\r\nContent-Length: 5\r\n\r\n")
        await writer.drain()
        await asyncio.sleep(0.02)
        writer.write(b"moved")

    async def scenario():
        async with Site(answer) as site, HttpClient(POLICY, resolver_backend=loopback()) as client:
            response = await client.fetch(site.url("/page"))
            return response.body, len(response.redirects), site.connections
    assert run(scenario()) == (b"ok", 1, 1)


@pytest.mark.parametrize("length, sent", [(10, b"never"), (10_000_000, b"x" * 200_000)])
def test_a_redirect_is_not_held_up_by_its_body(length, sent):
    async def answer(path, writer, nth):
        if path == "/image":
            writer.write(OK)
            return
        writer.write(b"HTTP/1.1 302 Found\r\nLocation: /image\r\nContent-Length: %d\r\n\r\n" % length + sent)

    async def scenario():
        async with Site(answer) as site, HttpClient(POLICY, resolver_backend=loopback()) as client:
            started = time.monotonic()
            response = await client.fetch(site.url("/page"))
            return response.body, site.connections, time.monotonic() - started
    body, connections, seconds = run(scenario())
    assert (body, connections) == (b"ok", 2) and seconds < 2


# -- a stuck answer ----------------------------------------------------------------------------------------

def test_a_body_that_stops_is_given_up_and_says_why():
    async def answer(path, writer, nth):
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nabc")

    async def scenario():
        async with Site(answer) as site, HttpClient(POLICY, resolver_backend=loopback(), read_timeout=0.6) as client:
            started = time.monotonic()
            with pytest.raises(FetchFailed, match=r"stopped arriving for 0\.3 s after 3 bytes"):
                await client.fetch(site.url())
            return time.monotonic() - started
    assert run(scenario()) < 0.55


def test_a_body_that_only_trickles_is_given_up():
    """Every byte used to reset the read timeout, so such an answer held its source's only place for ever."""
    async def answer(path, writer, nth):
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 100000\r\n\r\n")
        while True:
            writer.write(b"x")
            await writer.drain()
            await asyncio.sleep(0.05)

    async def scenario():
        async with Site(answer) as site, HttpClient(POLICY, resolver_backend=loopback(), read_timeout=0.4) as client:
            async with asyncio.timeout(5):
                with pytest.raises(FetchFailed, match="too slowly"):
                    await client.fetch(site.url())
    run(scenario())


def test_a_slow_line_that_keeps_moving_is_left_alone(monkeypatch):
    monkeypatch.setattr(http, "BODY_MIN_RATE", 100)

    async def answer(path, writer, nth):
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 400\r\n\r\n")
        for _ in range(20):
            writer.write(b"x" * 20)
            await writer.drain()
            await asyncio.sleep(0.05)

    async def scenario():
        async with Site(answer) as site, HttpClient(POLICY, resolver_backend=loopback(), read_timeout=0.4) as client:
            return len((await client.fetch(site.url())).body)
    assert run(scenario()) == 400


@pytest.mark.skipif(not hasattr(socket, "TCP_USER_TIMEOUT"), reason="Linux socket option")
@pytest.mark.parametrize("connect_timeout, seconds", [(10, 15), (30, 30)])
def test_a_dead_path_is_noticed_but_never_before_the_declared_connect_timeout(connect_timeout, seconds):
    async def scenario():
        async with Site(say_ok) as site, HttpClient(POLICY, resolver_backend=loopback(),
                                                    connect_timeout=connect_timeout) as client:
            await client.fetch(site.url())
            (protocol, _since), = [kept for pool in client._session.connector._conns.values() for kept in pool]
            sock = protocol.transport.get_extra_info("socket")
            return (sock.getsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE),
                    sock.getsockopt(socket.IPPROTO_TCP, socket.TCP_USER_TIMEOUT))
    keepalive, user_timeout = run(scenario())
    assert keepalive and user_timeout == seconds * 1000
