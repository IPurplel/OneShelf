"""A discarded browser preload releases its service interest."""
import asyncio
from types import SimpleNamespace

import pytest
from starlette.requests import Request

from oneshelf.api import library
from oneshelf.profiles.current import CurrentProfile


@pytest.mark.parametrize("prefetch", [True, False])
def test_a_page_nobody_waits_for_any_more_is_released(monkeypatch, prefetch):
    async def scenario():
        incoming = asyncio.Queue()
        await incoming.put({"type": "http.request", "body": b"", "more_body": False})
        request = Request({"type": "http", "method": "GET", "headers": []}, incoming.get)
        started = asyncio.Event()
        cancelled = asyncio.Event()

        class Reader:
            async def page(self, unit_id, index, *, prefetch, known, opened_by):
                started.set()
                try:
                    await asyncio.Event().wait()
                except asyncio.CancelledError:
                    cancelled.set()
                    raise

        monkeypatch.setattr(library, "services", lambda request: SimpleNamespace(reader=Reader()))
        response_task = asyncio.create_task(library.reader_page(request, "unit", 1, prefetch=prefetch,
                                                                who=CurrentProfile("first", True)))
        await asyncio.wait_for(started.wait(), timeout=0.5)
        await incoming.put({"type": "http.disconnect"})
        response = await asyncio.wait_for(response_task, timeout=0.5)
        return response.status_code, cancelled.is_set()

    status, cancelled = asyncio.run(scenario())
    assert status == 204 and cancelled


@pytest.mark.parametrize("asked", [False, True])
def test_a_list_nobody_waits_for_leaves_the_queue_but_an_answer_on_its_way_is_kept(monkeypatch, asked):
    async def scenario():
        incoming = asyncio.Queue()
        await incoming.put({"type": "http.request", "body": b"", "more_body": False})
        request = Request({"type": "http", "method": "GET", "headers": []}, incoming.get)
        started, answer, outcome = asyncio.Event(), asyncio.Event(), []

        class Reader:
            async def pages(self, unit_id):
                started.set()
                try:
                    await answer.wait()
                    outcome.append("kept")
                    return []
                except asyncio.CancelledError:
                    outcome.append("cancelled")
                    raise

            def on_its_way(self, unit_id, index):
                assert index is None
                return asked

        monkeypatch.setattr(library, "services", lambda request: SimpleNamespace(reader=Reader()))
        response_task = asyncio.create_task(library.reader_pages(request, "unit"))
        await asyncio.wait_for(started.wait(), timeout=0.5)
        await incoming.put({"type": "http.disconnect"})
        response = await asyncio.wait_for(response_task, timeout=0.5)
        answer.set()
        for _ in range(3):
            await asyncio.sleep(0)
        assert not library._finishing
        return response.status_code, outcome

    assert asyncio.run(scenario()) == (204, ["kept"] if asked else ["cancelled"])


def test_a_list_that_is_waited_for_is_answered(monkeypatch):
    async def scenario():
        request = Request({"type": "http", "method": "GET", "headers": []}, asyncio.Event().wait)

        class Reader:
            async def pages(self, unit_id):
                await asyncio.sleep(0.06)
                return []

            def on_its_way(self, unit_id, index):
                return False

        monkeypatch.setattr(library, "services", lambda request: SimpleNamespace(reader=Reader()))
        return await library.reader_pages(request, "unit")

    assert asyncio.run(scenario()) == {"reading_unit_id": "unit", "pages": []}
