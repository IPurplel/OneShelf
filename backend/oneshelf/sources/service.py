"""Source service: runs plugin capabilities through Core infrastructure and records passive health."""
from __future__ import annotations

import asyncio
import logging
import sqlite3
import time
from typing import Any

from oneshelf.net.governor import Priority, TrafficGovernor
from oneshelf.net.http import HttpClient, HttpResponse
from oneshelf.net.policy import policy_for_plugin
from oneshelf.plugins.manager import PluginManager, PluginUnavailable
from oneshelf.plugins.package import PluginPackage
from oneshelf.plugins.schema import is_text_reader
from oneshelf.plugins.results import ListResult
from oneshelf.plugins.runtime import AuthRequired, CapabilityError, RateLimited, RecipeRuntime, TrafficDeferred
from oneshelf.sessions.manager import SessionManager
from oneshelf.sources.fetcher import DevHostsResolver, SourceFetcher, raise_for_rate_limit
from oneshelf.sources.health import record_signal
from oneshelf.sources.shared import SharedAnswers
from oneshelf.net.policy import TEST_SOURCE_ID
from oneshelf.sessions.manager import cookie_header_from_state
from oneshelf.sessions.store import SessionState
from oneshelf.sources.browser_fetcher import BrowserFetcher


class _CandidateSessions:
    """Session provider for validating a captured login before it replaces the stored session."""

    def __init__(self, session: SessionState) -> None:
        self.session = session

    def cookie_header(self, source_id, auth, *, capability, recipe_auth, url):
        return cookie_header_from_state(self.session, auth, capability=capability, recipe_auth=recipe_auth, url=url)

    def refresh_cookies(self, *args, **kwargs):
        return None


logger = logging.getLogger(__name__)
HEALTH_EVENT_INTERVAL = 60.0


class SourceService:
    def __init__(self, conn: sqlite3.Connection, plugins: PluginManager, governor: TrafficGovernor,
                 sessions: SessionManager | None, *, dev_test_source: bool = False,
                 dev_hosts: dict[str, tuple[str, int]] | None = None, resolver_backend=None, browser=None,
                 events=None, clock=time.monotonic) -> None:
        self.conn = conn
        self.events = events
        self.clock = clock
        self._health_published: dict[str, tuple[str, float]] = {}
        self.plugins = plugins
        self.governor = governor
        self.sessions = sessions
        self.dev_test_source = dev_test_source
        self.dev_hosts = dev_hosts or {}
        self.resolver_backend = resolver_backend  # injectable DNS for tests; None = system resolver
        self.browser = browser
        self._clients: dict[tuple[str, str], HttpClient] = {}
        self._ech_clients = {}
        self._ech_lock = asyncio.Lock()
        self._shared = SharedAnswers(governor)

    async def __aenter__(self) -> SourceService:
        return self

    async def __aexit__(self, *exc) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        self._shared.close()
        for client in self._clients.values():
            await client.__aexit__(None, None, None)
        self._clients.clear()
        for client in self._ech_clients.values():
            await client.__aexit__(None, None, None)
        self._ech_clients.clear()

    def policy_for(self, package: PluginPackage):
        network = package.manifest.network
        return policy_for_plugin(package.id, domains=list(network.domains), cdn_domains=list(network.cdn_domains),
                                 allow_http=network.allow_http, dev_test_source_enabled=self.dev_test_source)

    def resolver_for(self, package: PluginPackage, policy):
        if policy.dev_loopback_exception and package.id == TEST_SOURCE_ID:
            return DevHostsResolver(self.dev_hosts)
        return self.resolver_backend

    async def _client(self, package: PluginPackage) -> HttpClient:
        key = (package.id, package.sha256)
        if key not in self._clients:
            stale = [k for k in self._clients if k[0] == package.id and k[1] != package.sha256]
            for k in stale:
                await self._clients.pop(k).__aexit__(None, None, None)
            policy = self.policy_for(package)
            timeouts = package.source.timeouts
            client = HttpClient(policy, resolver_backend=self.resolver_for(package, policy),
                                connect_timeout=timeouts.connect_seconds, read_timeout=timeouts.read_seconds)
            self._clients[key] = await client.__aenter__()
        return self._clients[key]

    def _configure_governor(self, package: PluginPackage) -> None:
        """What the package declares, handed to the governor before every request: its rate and burst for the
        site's own pages, and (plugin API 1.4) an optional separate budget for images and files."""
        limits = package.source.rate_limit
        resources = limits.resources
        self.governor.configure_source(
            package.id, concurrency=limits.concurrency, requests_per_minute=limits.requests_per_minute,
            burst=limits.burst,
            resource_concurrency=resources.concurrency if resources is not None else None,
            resource_requests_per_minute=resources.requests_per_minute if resources is not None else None)

    async def _native_provider(self, package, priority):
        from oneshelf.net.ech import EchClient
        from oneshelf.plugins.native.noorbook import NoorBookProvider

        self._configure_governor(package)
        key = (package.id, package.sha256)
        policy = self.policy_for(package)
        async with self._ech_lock:
            if key not in self._ech_clients:
                for old in [k for k in self._ech_clients if k[0] == package.id and k != key]:
                    await self._ech_clients.pop(old).__aexit__(None, None, None)
                client = EchClient(policy, resolver_backend=self.resolver_for(package, policy),
                                   timeout=package.source.timeouts.read_seconds)
                self._ech_clients[key] = await client.__aenter__()
        return NoorBookProvider(self._ech_clients[key], self.browser, self.governor, policy, priority,
                                resolver_backend=self.resolver_for(package, policy))

    async def _fetcher(self, plugin_id: str, priority: Priority, *,
                       fresh: bool = False) -> tuple[PluginPackage, SourceFetcher]:
        package = self.plugins.load_active(plugin_id)
        self._configure_governor(package)
        return package, self._make_fetcher(package, await self._client(package), self.sessions, priority,
                                           shared=self._shared, fresh=fresh)

    def _make_fetcher(self, package: PluginPackage, client: HttpClient, sessions, priority: Priority,
                      **sharing) -> SourceFetcher:
        browser_fetcher = None
        if self.browser is not None:
            policy = self.policy_for(package)
            browser_fetcher = BrowserFetcher(package, self.browser, policy, self.resolver_for(package, policy),
                                             self.governor, sessions, priority)
        return SourceFetcher(package, client, self.governor, sessions, priority, browser=browser_fetcher, **sharing)

    async def validate_candidate(self, plugin_id: str, session: SessionState) -> bool | None:
        """Check a not-yet-stored session with the plugin's check_session capability (None = cannot check)."""
        package = self.plugins.load_active(plugin_id)
        if "check_session" not in package.recipes:
            return None
        candidate = _CandidateSessions(session)
        fetcher = self._make_fetcher(package, await self._client(package), candidate, Priority.INTERACTIVE)
        try:
            result = await RecipeRuntime(package, fetcher).run("check_session", {})
        except CapabilityError:
            return False
        return result.logged_in

    def _record(self, package: PluginPackage, capability: str, outcome: str, category: str | None) -> None:
        record_signal(self.conn, package.id, capability, outcome, category, package.version)
        self._publish_health(package.id, outcome)
        if outcome == "failure":
            # §43: what went wrong, as identifiers and a category — never the response that caused it.
            logger.warning("%s %s failed: %s (plugin %s)", package.id, capability, category, package.version)

    def _publish_health(self, source_id: str, outcome: str) -> None:
        """Tell open clients a source's health may have changed (UI-004): at once when the outcome changes,
        otherwise at most once a minute per source, so a busy search or reader never floods the event channel.
        """
        if self.events is None:
            return
        now = self.clock()
        previous = self._health_published.get(source_id)
        if previous is not None and previous[0] == outcome and now - previous[1] < HEALTH_EVENT_INTERVAL:
            return
        self._health_published[source_id] = (outcome, now)
        self.events.publish("source.health", {"source_id": source_id}, profile_id=None)

    def _auth_failed(self, plugin_id: str) -> None:
        if self.sessions is not None and self.sessions.state(plugin_id) == "connected":
            self.sessions.mark_needs_reconnect(plugin_id, "source rejected the session")

    def sources_with_capability(self, capability: str) -> list[tuple[str, str]]:
        """Active plugins providing a capability, with their versions (used for cache namespacing)."""
        found = []
        for record in self.plugins.list():
            if record.state != "active":
                continue
            try:
                package = self.plugins.load_active(record.id)
            except PluginUnavailable:
                continue
            if capability in package.manifest.capabilities:
                found.append((record.id, package.version))
        return found

    def reads_text(self, plugin_id: str) -> bool:
        """Whether this source's reader yields text units rather than image pages (plugin API 1.2)."""
        try:
            package = self.plugins.load_active(plugin_id)
        except PluginUnavailable:
            return False
        return is_text_reader(package.recipes.get("reader"))

    def available(self, plugin_id: str) -> bool:
        """Whether the source's plugin is installed and active right now."""
        try:
            self.plugins.load_active(plugin_id)
        except PluginUnavailable:
            return False
        return True

    def record_outcome(self, plugin_id: str, capability: str, outcome: str, category: str | None) -> None:
        """A health signal from work done outside `run` (a reader page, for instance; §21)."""
        try:
            package = self.plugins.load_active(plugin_id)
        except PluginUnavailable:
            return
        self._record(package, capability, outcome, category)

    def reads_online(self, plugin_id: str) -> bool:
        """Whether this source can be read without its file: a download-only source cannot."""
        try:
            package = self.plugins.load_active(plugin_id)
        except PluginUnavailable:
            return False
        return "reader" in package.manifest.capabilities

    def resource_places(self, plugin_id: str) -> int:
        """How many of this source's images may be on their way at once, as its package declares: in its own
        budget for resources when it has one, else in the one everything shares."""
        try:
            limits = self.plugins.load_active(plugin_id).source.rate_limit
        except PluginUnavailable:
            return 1
        return limits.resources.concurrency if limits.resources is not None else limits.concurrency

    def supports_download(self, plugin_id: str) -> bool:
        """Whether the active source supports Core's permanent download pipeline."""
        try:
            package = self.plugins.load_active(plugin_id)
        except PluginUnavailable:
            return False
        return package.manifest.native_profile is None and bool({'downloads', 'reader'} & package.recipes.keys())

    def downloads(self, plugin_id: str) -> bool:
        """Whether this source can hand OneShelf a file for a unit (its `downloads` recipe)."""
        try:
            package = self.plugins.load_active(plugin_id)
        except PluginUnavailable:
            return False
        return "downloads" in package.recipes

    def searchable_sources(self) -> list[tuple[str, str]]:
        return self.sources_with_capability("search")

    async def run(self, plugin_id: str, capability: str, inputs: dict[str, Any], *,
                  priority: Priority = Priority.INTERACTIVE, pages: tuple[int, int] | None = None,
                  fresh: bool = False):
        """`fresh`: ask the site even when it answered the same request a moment ago (sources/shared.py). Checks
        for something new (Follow, health) always do."""
        fresh = fresh or priority >= Priority.FOLLOW
        package = self.plugins.load_active(plugin_id)
        native = fetcher = None
        if package.manifest.native_profile is not None:
            native = await self._native_provider(package, priority)
        else:
            package, fetcher = await self._fetcher(plugin_id, priority, fresh=fresh)
        recipe = package.recipes.get(capability)
        if recipe is not None:
            # The core offers context (a track's language, for instance); a source that does not declare
            # an input simply does not receive it, instead of failing the call.
            inputs = {name: value for name, value in inputs.items() if name in recipe.inputs}
        try:
            if native is not None:
                if pages is not None and pages[0] > 0:
                    raise CapabilityError("unsupported", "this source can only be read from its first page")
                result = await native.run(capability, inputs)
            else:
                result = await RecipeRuntime(package, fetcher).run(capability, inputs, pages=pages)
        except AuthRequired:
            self._shared.forget(plugin_id)
            self._auth_failed(plugin_id)
            self._record(package, capability, "failure", "auth_failure")
            raise
        except TrafficDeferred:
            raise                 # Core held it back itself: nothing the source did (see TrafficDeferred)
        except RateLimited as exc:
            self._record(package, capability, "failure", "rate_limit")
            raise
        except CapabilityError as exc:
            self._shared.forget(plugin_id)
            self._record(package, capability, "failure", exc.category)
            raise
        if isinstance(result, ListResult) and (result.evidence.issues or not result.complete):
            self._shared.forget(plugin_id)
        if fetcher is not None and not fetcher.is_evidence:
            return result         # the same answer again: it was counted when it was first read
        if isinstance(result, ListResult) and result.evidence.issues:
            categories = [i.category for i in result.evidence.issues]
            failures = [c for c in categories if c != "not_found"]
            if failures:
                self._record(package, capability, "failure", failures[0])
            else:
                self._record(package, capability, "content_missing", "not_found")
        else:
            self._record(package, capability, "success", None)
        return result

    async def fetch_resource_to(self, plugin_id: str, url: str, path, *, capability: str,
                                priority: Priority = Priority.MANUAL, max_bytes: int | None = None,
                                headers: dict[str, str] | None = None, resume_from: int = 0,
                                validator: str | None = None):
        """`fetch_resource`, with the body written to `path` instead of held in memory (I-101)."""
        if self.plugins.load_active(plugin_id).manifest.native_profile is not None:
            raise CapabilityError("unsupported", "This native source provides online reading, not file downloads")
        package, fetcher = await self._fetcher(plugin_id, priority)
        recipe = package.recipes.get(capability)
        auth_mode = recipe.request.auth if recipe is not None else "none"
        declared = dict(recipe.resource_headers) if recipe is not None else {}
        declared.update(headers or {})
        response = await fetcher.stream(url, path, capability=capability, auth_mode=auth_mode, max_bytes=max_bytes,
                                        headers=declared or None, resume_from=resume_from, validator=validator)
        if response.status == 429:
            self._record(package, capability, "failure", "rate_limit")
            raise_for_rate_limit(response)
        if response.status in (401, 403) and auth_mode != "none":
            self._auth_failed(plugin_id)
            raise AuthRequired()
        return response

    async def fetch_resource(self, plugin_id: str, url: str, *, capability: str,
                             priority: Priority = Priority.MANUAL, max_bytes: int | None = None,
                             headers: dict[str, str] | None = None) -> HttpResponse:
        """Fetch a resource descriptor URL (images, files) with the capability's session scope."""
        package = self.plugins.load_active(plugin_id)
        if package.manifest.native_profile is not None:
            native = await self._native_provider(package, priority)
            response = await native.resource(url, capability=capability, max_bytes=max_bytes, headers=headers)
            if response.status == 429:
                self._record(package, capability, "failure", "rate_limit")
                raise_for_rate_limit(response)
            return response
        package, fetcher = await self._fetcher(plugin_id, priority)
        recipe = package.recipes.get(capability)
        auth_mode = recipe.request.auth if recipe is not None else "none"
        # A recipe may declare what its own resources need — an image CDN that refuses a request without
        # a Referer, say. The caller still wins, and the transport still owns everything else (§9, §12).
        declared = dict(recipe.resource_headers) if recipe is not None else {}
        declared.update(headers or {})
        response = await fetcher.request(url, capability=capability, auth_mode=auth_mode, max_bytes=max_bytes,
                                         headers=declared or None, lane="resource")
        if response.status == 429:
            self._record(package, capability, "failure", "rate_limit")
            raise_for_rate_limit(response)
        if response.status in (401, 403) and auth_mode != "none":
            self._auth_failed(plugin_id)
            raise AuthRequired()
        return response
