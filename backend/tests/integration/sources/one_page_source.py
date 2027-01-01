"""A source like most community adapters: one page carries a work's details, its units and their images, so its
`work`, `catalog` and `reader` recipes all ask for the same address. The site counts what it is asked."""
from __future__ import annotations

import asyncio
import threading
import zipfile
from pathlib import Path

import yaml
from aiohttp import web

from testsource.server import png

SOURCE = "oneshelf.test-source"          # the one identity that may reach a loopback address
SITE = "http://testsource.example"
PAGE = ("<html><body><h1 class='title'>One Page</h1><p class='about'>All of it here.</p>"
        "<ul><li><a data-unit='one'>Chapter 1</a></li></ul>"
        f"<img class='page' src='{SITE}/image/1'><img class='page' src='{SITE}/image/2'></body></html>")


def _recipe(capability: str, extract: dict, **extra) -> dict:
    inputs = ["unit_key"] if capability in ("reader", "downloads") else ["listing_key"]
    return {"capability": capability, "inputs": inputs,
            "request": {"url": "{base_url}/book/{%s:path}" % inputs[0], "auth": "none" if capability == "reader" else "optional"},
            "response": {"format": "html"}, "extract": extract, **extra}


SINGLE = {"pagination": {"mode": "none", "complete_when": "single_response"}}
RECIPES = {
    "work": _recipe("work", {"fields": {"title": {"css": "h1.title::text"}, "description": {"css": "p.about::text"}}}),
    "catalog": _recipe("catalog", {"items": {"css": "li a"}, "order": "source_listed", "fields": {
        "unit_key": {"css": "::attr(data-unit)", "required": True}, "title": {"css": "::text"}}}, **SINGLE),
    "reader": _recipe("reader", {"items": {"css": "img.page"}, "fields": {
        "url": {"css": "::attr(src)", "required": True}}}, **SINGLE),
}


def build_one_page(destination: Path, *, requests_per_minute: int = 600, recipes: dict | None = None) -> Path:
    recipes = recipes or RECIPES
    manifest = {
        "schema": "oneshelf.osp/1", "id": SOURCE, "name": "One Page", "version": "1.0.0", "api": "1.0",
        "description": "One page for everything.", "publisher": "OneShelf", "capabilities": list(recipes),
        "network": {"domains": ["testsource.example"], "cdn_domains": [], "allow_http": True},
        "auth": {"login_url": f"{SITE}/login", "session_domains": ["testsource.example"], "optional_for": ["work", "catalog"]},
        "defaults": {"language": "en", "content_type": "manga"}}
    source = {"base_url": SITE, "rate_limit": {"requests_per_minute": requests_per_minute, "concurrency": 1}}
    inputs = {name: ("unit_key" if name == "reader" else "listing_key") for name in recipes}
    cases = [{"capability": name, "inputs": {inputs[name]: "one"},
              "fixtures": [{"url": f"{SITE}/book/one", "file": "fixtures/page.html"}],
              "expect": {"fields_present": ["url" if name == "reader" else "unit_key" if name == "catalog" else "title"]}}
             for name in recipes]
    files = {"manifest.yaml": manifest, "source.yaml": source, "tests/tests.yaml": {"cases": cases},
             **{f"recipes/{name}.yaml": recipe for name, recipe in recipes.items()}}
    with zipfile.ZipFile(destination, "w") as package:
        for name, content in files.items():
            package.writestr(name, yaml.safe_dump(content, sort_keys=False))
        package.writestr("tests/fixtures/page.html", PAGE)
    return destination


class OnePageSite:
    """`answers` holds what the next page requests get, before the ordinary page: a status, or an event the
    request waits for."""

    def __init__(self) -> None:
        self.log: list[str] = []
        self.answers: list = []
        self.page = PAGE

    @property
    def pages(self) -> int:
        return sum(1 for path in self.log if path.startswith("/book/"))

    def app(self) -> web.Application:
        async def book(request):
            self.log.append(request.path_qs)
            answer = self.answers.pop(0) if self.answers else 200
            if isinstance(answer, asyncio.Event):
                await answer.wait()
                answer = 200
            return web.Response(status=answer, text=self.page, content_type="text/html")

        async def image(request):
            self.log.append(request.path_qs)
            return web.Response(body=png(), content_type="image/png")

        app = web.Application()
        app.add_routes([web.get("/book/{key}", book), web.get("/image/{n}", image)])
        return app

    async def __aenter__(self) -> OnePageSite:
        self.runner = web.AppRunner(self.app(), shutdown_timeout=0.1)     # a gate may still be shut
        await self.runner.setup()
        site = web.TCPSite(self.runner, "127.0.0.1", 0)
        await site.start()
        self.port = site._server.sockets[0].getsockname()[1]
        return self

    async def __aexit__(self, *exc) -> None:
        await self.runner.cleanup()

    def hosts(self) -> dict[str, tuple[str, int]]:
        return {"testsource.example": ("127.0.0.1", self.port)}


class BackgroundSite(OnePageSite):
    """The same site on a thread of its own, for tests that drive the whole app."""

    def __enter__(self) -> BackgroundSite:
        self._ready, self._stop = threading.Event(), threading.Event()

        async def serve():
            async with self:
                self._ready.set()
                while not self._stop.is_set():
                    await asyncio.sleep(0.02)

        self._thread = threading.Thread(target=lambda: asyncio.run(serve()), daemon=True)
        self._thread.start()
        assert self._ready.wait(10)
        return self

    def __exit__(self, *exc) -> None:
        self._stop.set()
        self._thread.join(10)
