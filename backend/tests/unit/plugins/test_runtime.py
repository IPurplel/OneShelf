"""Recipe runtime: typed results, Unknown preservation, completeness evidence (Master §5.1, §9, G3/G4)."""
import asyncio
import copy
import json

import pytest

from oneshelf.net.http import FetchFailed
from oneshelf.net.policy import DisallowedTarget
from oneshelf.plugins.package import load_package
from oneshelf.plugins.runtime import (
    AuthRequired,
    CapabilityError,
    FetchedResponse,
    RateLimited,
    RecipeRuntime,
    run_packaged_tests,
)
from tests.fixtures.osp import MANIFEST, RECIPES, SOURCE, build_osp


class MemoryFetcher:
    """url -> (status, body, headers) or an exception instance; records requests."""

    def __init__(self, routes):
        self.routes = routes
        self.requests = []

    async def fetch(self, request):
        self.requests.append(request)
        route = self.routes.get(request.url)
        if route is None:
            raise FetchFailed(f"no route for {request.url}")
        if isinstance(route, Exception):
            raise route
        status, body, *rest = route
        headers = rest[0] if rest else {}
        final_url = headers.pop("x-final-url", request.url) if headers else request.url
        return FetchedResponse(url=final_url, status=status, headers=headers,
                               body=body.encode() if isinstance(body, str) else body)


def package(tmp_path, manifest=None, recipes=None, source=None, tests=None, **kw):
    return load_package(build_osp(tmp_path / "p.osp", manifest=manifest, recipes=recipes, source=source, tests=tests, **kw))


def run(runtime, capability, **inputs):
    return asyncio.run(runtime.run(capability, inputs))


def search_page(*titles_ids):
    return "<ul>" + "".join(f"<li class='result'><a href='/work/{i}'> {t} </a></li>" for t, i in titles_ids) + "</ul>"


S = "https://books.example/search?q=moon&page="


def test_search_paginates_until_empty_page_and_dedupes(tmp_path):
    fetcher = MemoryFetcher({
        S + "1": (200, search_page(("Moon", 1), ("Moonlight", 2))),
        S + "2": (200, search_page(("Moonlight", 2), ("قمر", 3))),
        S + "3": (200, "<ul></ul>"),
    })
    result = run(RecipeRuntime(package(tmp_path), fetcher), "search", query="moon", page=None)
    assert [i.listing_key for i in result.items] == ["1", "2", "3"]
    assert result.items[2].title == "قمر"
    assert result.items[0].url == "https://books.example/work/1"
    assert result.items[0].creator is None  # Unknown, not empty string
    assert result.complete and result.evidence.stop_reason == "empty_page" and result.evidence.pages == 3
    assert result.evidence.duplicates == 1


def test_page_cap_without_stop_evidence_is_incomplete(tmp_path):
    routes = {S + str(p): (200, search_page((f"T{p}", p))) for p in range(1, 6)}
    result = run(RecipeRuntime(package(tmp_path), MemoryFetcher(routes)), "search", query="moon", page=None)
    assert len(result.items) == 5 and not result.complete
    assert result.evidence.stop_reason == "page_cap_reached"


def test_repeated_page_is_incomplete(tmp_path):
    routes = {S + "1": (200, search_page(("A", 1))), S + "2": (200, search_page(("A", 1)))}
    result = run(RecipeRuntime(package(tmp_path), MemoryFetcher(routes)), "search", query="moon", page=None)
    assert not result.complete and result.evidence.stop_reason == "repeated_page"


def test_failure_mid_pagination_keeps_partial_items_but_is_incomplete(tmp_path):
    routes = {S + "1": (200, search_page(("A", 1))), S + "2": (500, "oops")}
    result = run(RecipeRuntime(package(tmp_path), MemoryFetcher(routes)), "search", query="moon", page=None)
    assert [i.listing_key for i in result.items] == ["1"]
    assert not result.complete and result.evidence.issues[0].category == "server_error"


def test_blocked_redirect_or_transport_error_is_incomplete(tmp_path):
    routes = {S + "1": (200, search_page(("A", 1))), S + "2": DisallowedTarget("domain not allowlisted")}
    result = run(RecipeRuntime(package(tmp_path), MemoryFetcher(routes)), "search", query="moon", page=None)
    assert not result.complete and result.evidence.issues[0].category == "blocked"


def test_rate_limit_is_reported_with_retry_after(tmp_path):
    routes = {S + "1": (429, "slow down", {"Retry-After": "120"})}
    with pytest.raises(RateLimited) as info:
        run(RecipeRuntime(package(tmp_path), MemoryFetcher(routes)), "search", query="moon", page=None)
    assert info.value.retry_after == 120


def catalog_json(units):
    return json.dumps({"units": units})


C = "https://books.example/api/work/42/units"


def test_catalog_units_preserve_raw_titles_numbers_and_unknowns(tmp_path):
    units = [
        {"id": "u1", "title": "Prologue", "label": "Prologue"},
        {"id": "u2", "title": "الفصل ٣٫٥", "label": "الفصل ٣٫٥"},
        {"id": "u3", "title": "Chapter 4", "label": "Chapter 4"},
        {"id": "u4", "title": None, "label": None},
    ]
    result = run(RecipeRuntime(package(tmp_path), MemoryFetcher({C: (200, catalog_json(units))})), "catalog", listing_key="42")
    assert result.complete and result.evidence.stop_reason == "single_response"
    assert [u.unit_key for u in result.units] == ["u1", "u2", "u3", "u4"]
    assert [u.number for u in result.units] == [None, "3.5", "4", None]
    assert result.units[1].raw_title == "الفصل ٣٫٥"
    assert result.units[3].raw_title is None and result.units[3].unit_type == "unknown"
    assert [u.order_index for u in result.units] == [0, 1, 2, 3]


def test_catalog_item_missing_identity_makes_catalog_incomplete(tmp_path):
    units = [{"id": "u1", "title": "One"}, {"title": "no id"}]
    result = run(RecipeRuntime(package(tmp_path), MemoryFetcher({C: (200, catalog_json(units))})), "catalog", listing_key="42")
    assert not result.complete and [u.unit_key for u in result.units] == ["u1"]
    assert result.evidence.issues[0].category == "catalog_validation_failure"


def test_reverse_order_catalog(tmp_path):
    recipes = copy.deepcopy(RECIPES)
    recipes["catalog"]["extract"]["order"] = "reverse"
    units = [{"id": "newest"}, {"id": "middle"}, {"id": "oldest"}]
    result = run(RecipeRuntime(package(tmp_path, recipes=recipes), MemoryFetcher({C: (200, catalog_json(units))})),
                 "catalog", listing_key="42")
    assert [u.unit_key for u in result.units] == ["oldest", "middle", "newest"]


def test_invalid_json_is_parser_failure(tmp_path):
    result = run(RecipeRuntime(package(tmp_path), MemoryFetcher({C: (200, "<html>Just a moment...</html>")})),
                 "catalog", listing_key="42")
    assert not result.complete and result.evidence.issues[0].category == "parser_failure"


def test_total_count_completion(tmp_path):
    recipes = copy.deepcopy(RECIPES)
    recipes["catalog"]["inputs"] = ["listing_key", "page"]
    recipes["catalog"]["request"]["url"] = "{base_url}/api/work/{listing_key:path}/units?page={page}"
    recipes["catalog"]["pagination"] = {"mode": "page_number", "start": 1, "max_pages": 10, "stop_when": "total_count",
                                        "total": {"json": "$.total"}}
    base = "https://books.example/api/work/42/units?page="

    def page(ids, total=3):
        return json.dumps({"total": total, "units": [{"id": i} for i in ids]})

    full = MemoryFetcher({base + "1": (200, page(["a", "b"])), base + "2": (200, page(["c"]))})
    result = run(RecipeRuntime(package(tmp_path, recipes=recipes), full), "catalog", listing_key="42", page=None)
    assert result.complete and result.evidence.stop_reason == "total_reached"
    short = MemoryFetcher({base + "1": (200, page(["a", "b"])), base + "2": (200, page([]))})
    result = run(RecipeRuntime(package(tmp_path, recipes=recipes), short), "catalog", listing_key="42", page=None)
    assert not result.complete and result.evidence.stop_reason == "total_not_reached"


def test_next_link_pagination_and_loop_detection(tmp_path):
    recipes = copy.deepcopy(RECIPES)
    recipes["search"]["pagination"] = {"mode": "next_link", "max_pages": 10, "stop_when": "no_next",
                                       "next": {"css": "a.next::attr(href)", "transforms": ["normalize_url"]}}
    p1 = search_page(("A", 1)) + "<a class='next' href='/search?q=moon&page=2'>next</a>"
    p2 = search_page(("B", 2))
    result = run(RecipeRuntime(package(tmp_path, recipes=recipes), MemoryFetcher({S + "1": (200, p1), S + "2": (200, p2)})),
                 "search", query="moon", page=1)
    assert [i.listing_key for i in result.items] == ["1", "2"] and result.complete
    loop = search_page(("A", 1)) + "<a class='next' href='/search?q=moon&page=1'>again</a>"
    result = run(RecipeRuntime(package(tmp_path, recipes=recipes), MemoryFetcher({S + "1": (200, loop)})),
                 "search", query="moon", page=1)
    assert not result.complete and result.evidence.stop_reason == "pagination_loop"


def test_auth_required_capability_detects_login_redirect(tmp_path):
    manifest = copy.deepcopy(MANIFEST)
    manifest["auth"] = {"login_url": "https://books.example/login", "session_domains": ["books.example"],
                        "required_for": ["catalog"]}
    recipes = copy.deepcopy(RECIPES)
    recipes["catalog"]["request"]["auth"] = "required"
    routes = {C: (200, "<form>login</form>", {"x-final-url": "https://books.example/login?next=/api"})}
    with pytest.raises(AuthRequired):
        run(RecipeRuntime(package(tmp_path, manifest=manifest, recipes=recipes), MemoryFetcher(routes)),
            "catalog", listing_key="42")
    with pytest.raises(AuthRequired):
        run(RecipeRuntime(package(tmp_path, manifest=manifest, recipes=recipes), MemoryFetcher({C: (401, "no")})),
            "catalog", listing_key="42")


def test_work_and_session_check_capabilities(tmp_path):
    manifest = copy.deepcopy(MANIFEST)
    manifest["capabilities"] = ["search", "catalog", "work", "check_session"]
    recipes = copy.deepcopy(RECIPES)
    recipes["work"] = {
        "capability": "work", "inputs": ["listing_key"],
        "request": {"url": "{base_url}/work/{listing_key:path}"},
        "response": {"format": "html"},
        "extract": {"fields": {
            "title": {"xpath": "//h1/text()", "transforms": ["trim"]},
            "aliases": {"css": "ul.aliases li", "all": True},
            "creator": {"css": ".author::text"},
            "content_type": {"css": ".type::text"},
        }},
    }
    recipes["check_session"] = {
        "capability": "check_session", "request": {"url": "{base_url}/account"}, "response": {"format": "html"},
        "extract": {"fields": {"logged_in": {"css": "a.logout", "exists": True}}},
    }
    html = "<h1> The Moon </h1><ul class='aliases'><li>القمر</li><li>La Lune</li></ul><span class='type'>novel</span>"
    routes = {"https://books.example/work/42": (200, html),
              "https://books.example/account": (200, "<a class='logout'>out</a>")}
    rt = RecipeRuntime(package(tmp_path, manifest=manifest, recipes=recipes), MemoryFetcher(routes))
    work = run(rt, "work", listing_key="42")
    assert work.title == "The Moon" and work.aliases == ["القمر", "La Lune"]
    assert work.creator is None and work.content_type == "novel"
    assert run(rt, "check_session").logged_in is True


def test_unknown_classification_values_become_unknown(tmp_path):
    recipes = copy.deepcopy(RECIPES)
    recipes["search"]["extract"]["fields"]["content_type"] = {"css": ".t::text"}
    recipes["search"]["extract"]["fields"]["language"] = {"css": ".l::text"}
    recipes["search"]["pagination"] = {"mode": "none", "complete_when": "single_response"}
    html = "<ul><li class='result'><a href='/work/1'>X</a><span class='t'>webtoon-ish</span><span class='l'>Arabic!!</span></li></ul>"
    result = run(RecipeRuntime(package(tmp_path, recipes=recipes), MemoryFetcher({S + "1": (200, html)})),
                 "search", query="moon", page=1)
    assert result.items[0].content_type is None and result.items[0].language is None


def test_inputs_are_validated(tmp_path):
    rt = RecipeRuntime(package(tmp_path), MemoryFetcher({}))
    with pytest.raises(CapabilityError):
        run(rt, "catalog")  # missing listing_key
    with pytest.raises(CapabilityError):
        run(rt, "catalog", listing_key="42", query="x")  # undeclared input
    with pytest.raises(CapabilityError):
        run(rt, "reader", unit_key="1")  # undeclared capability


def test_packaged_tests_pass_and_fail(tmp_path):
    report = asyncio.run(run_packaged_tests(package(tmp_path)))
    assert report.passed, report.failures
    tests = {"cases": [{"capability": "search", "inputs": {"query": "moon", "page": 1},
                        "fixtures": [{"url": "https://books.example/search?q=moon&page=1", "file": "fixtures/search.html"}],
                        "expect": {"min_items": 5}}]}
    report = asyncio.run(run_packaged_tests(package(tmp_path, tests=tests)))
    assert not report.passed and "min_items" in report.failures[0]


def test_packaged_tests_map_catalog_title_to_raw_title(tmp_path):
    tests = {"cases": [{"capability": "catalog", "inputs": {"listing_key": "42"},
                        "fixtures": [{"url": C, "file": "fixtures/units.json"}],
                        "expect": {"min_items": 2, "fields_present": ["unit_key", "title"], "complete": True,
                                   "first": {"title": "Prologue", "number": None}}}]}
    units = json.dumps({"units": [{"id": "p", "title": "Prologue", "label": "Prologue"}, {"id": "c1", "title": "Ch 1"}]})
    report = asyncio.run(run_packaged_tests(package(tmp_path, tests=tests, extra_files={"tests/fixtures/units.json": units})))
    assert report.passed, report.failures


def test_health_json_boolean_and_not_found_category(tmp_path):
    manifest = copy.deepcopy(MANIFEST)
    manifest["capabilities"] = ["search", "catalog", "health"]
    recipes = copy.deepcopy(RECIPES)
    recipes["health"] = {"capability": "health", "request": {"url": "{base_url}/health"}, "response": {"format": "json"},
                         "extract": {"fields": {"ok": {"json": "$.ok"}}}}
    routes = {"https://books.example/health": (200, '{"ok": true}'), C: (404, "gone")}
    rt = RecipeRuntime(package(tmp_path, manifest=manifest, recipes=recipes), MemoryFetcher(routes))
    assert run(rt, "health").ok is True
    result = run(rt, "catalog", listing_key="42")
    assert result.evidence.issues[0].category == "not_found"


def test_a_json_response_can_say_where_its_markup_is(tmp_path):
    """Plenty of sites answer their own XHR with `{"data": {"body": "<li>…"}}` (Master §14).

    The list is real markup; it just arrives inside a JSON envelope. Saying where it is keeps the
    extraction declarative instead of pushing a source-shaped special case into Core.
    """
    import copy

    recipes = copy.deepcopy(RECIPES)
    recipes["catalog"] = {
        "capability": "catalog", "inputs": ["listing_key", "page"],
        "request": {"method": "GET", "url": "{base_url}/series/{listing_key}/episodes?page={page}"},
        "response": {"format": "json", "markup_at": "$.data.body"},
        "extract": {
            "items": {"css": "li.episode"},
            "fields": {"unit_key": {"css": "::attr(data-id)", "required": True},
                       "title": {"css": "span.title::text", "transforms": ["trim"]}},
        },
        "pagination": {"mode": "page_number", "start": 1, "max_pages": 3, "stop_when": "empty_items"},
    }
    body = ('{"code":200,"data":{"body":"<ul>'
            '<li class=\\"episode\\" data-id=\\"11\\"><span class=\\"title\\">One</span></li>'
            '<li class=\\"episode\\" data-id=\\"12\\"><span class=\\"title\\">Two</span></li>'
            '</ul>"}}')
    pkg = package(tmp_path, recipes=recipes)
    base = pkg.source.base_url.rstrip("/")
    fetcher = MemoryFetcher({
        f"{base}/series/9/episodes?page=1": (200, body),
        f"{base}/series/9/episodes?page=2": (200, '{"code":200,"data":{"body":""}}'),
    })
    result = run(RecipeRuntime(pkg, fetcher), "catalog", listing_key="9", page=1)
    assert [u.unit_key for u in result.units] == ["11", "12"]
    assert [u.raw_title for u in result.units] == ["One", "Two"]
    assert result.complete


def test_markup_at_only_makes_sense_for_a_json_response(tmp_path):
    import copy

    recipes = copy.deepcopy(RECIPES)
    recipes["search"]["response"] = {"format": "html", "markup_at": "$.data.body"}
    with pytest.raises(Exception, match="markup_at"):
        package(tmp_path, recipes=recipes)


def test_an_item_template_can_use_the_recipe_s_own_inputs(tmp_path):
    """A one-unit catalog names the unit after the work it belongs to (§4.4, Gutenberg and Hindawi).

    Package validation has always allowed a recipe's inputs in an item template. The runtime did not
    pass them, so the field rendered as nothing and every item was dropped for a missing required
    field — silently, as a validation failure rather than as the wiring bug it was (I-23).
    """
    import copy

    recipes = copy.deepcopy(RECIPES)
    recipes["catalog"] = {
        "capability": "catalog", "inputs": ["listing_key"],
        "request": {"method": "GET", "url": "{base_url}/books/{listing_key}"},
        "response": {"format": "html"},
        "extract": {
            "items": {"css": "article.book"},
            "fields": {"unit_key": {"template": "{listing_key}", "required": True},
                       "title": {"css": "h2::text", "transforms": ["trim"]},
                       "unit_type": {"template": "one_shot"}},
        },
        "pagination": {"mode": "none", "complete_when": "single_response"},
    }
    pkg = package(tmp_path, recipes=recipes)
    base = pkg.source.base_url.rstrip("/")
    fetcher = MemoryFetcher({f"{base}/books/770": (200, '<article class="book"><h2>A Book</h2></article>')})
    result = run(RecipeRuntime(pkg, fetcher), "catalog", listing_key="770")
    assert [u.unit_key for u in result.units] == ["770"]
    assert result.units[0].unit_type == "one_shot" and result.units[0].raw_title == "A Book"


def test_a_site_that_answers_404_past_the_last_page_is_finished_not_broken(tmp_path):
    """WordPress returns 404 for a page beyond the last, which is an ending, not a failure.

    Reported as `page_failed`, a complete set of results came back marked incomplete with a `not_found`
    issue against it — a false negative about the source rather than about the search (I-26).
    """
    import copy

    recipes = copy.deepcopy(RECIPES)
    recipes["search"]["pagination"] = {"mode": "page_number", "start": 1, "max_pages": 5,
                                       "stop_when": "not_found"}
    pkg = package(tmp_path, recipes=recipes)
    base = pkg.source.base_url.rstrip("/")
    fetcher = MemoryFetcher({
        f"{base}/search?q=moon&page=1": (200, search_page(("Moon One", "1"), ("Moon Two", "2"))),
        f"{base}/search?q=moon&page=2": (404, "<html><body>Not found</body></html>"),
    })
    result = run(RecipeRuntime(pkg, fetcher), "search", query="moon", page=1)
    assert [i.listing_key for i in result.items] == ["1", "2"]
    assert result.complete, "everything the site had was collected, so the result is complete"
    assert result.evidence.stop_reason == "no_more_pages"
    assert result.evidence.issues == []


def test_a_404_on_the_very_first_page_is_still_a_failure(tmp_path):
    """Nothing was collected, so nothing may be claimed — the ending rule applies only after a page."""
    import copy

    recipes = copy.deepcopy(RECIPES)
    recipes["search"]["pagination"] = {"mode": "page_number", "start": 1, "max_pages": 5,
                                       "stop_when": "not_found"}
    pkg = package(tmp_path, recipes=recipes)
    base = pkg.source.base_url.rstrip("/")
    fetcher = MemoryFetcher({f"{base}/search?q=moon&page=1": (404, "<html><body>gone</body></html>")})
    result = run(RecipeRuntime(pkg, fetcher), "search", query="moon", page=1)
    assert result.items == [] and not result.complete
    assert [i.category for i in result.evidence.issues] == ["not_found"]


def test_api_11_extracts_available_reading_languages_without_original_language(tmp_path):
    manifest = copy.deepcopy(MANIFEST)
    manifest['api'] = '1.1'
    recipe = {
        'capability': 'search', 'inputs': ['query'],
        'request': {'url': '{base_url}/translations?query={query}'},
        'response': {'format': 'json'},
        'extract': {'items': {'json': '$.data[*]'}, 'fields': {
            'listing_key': {'json': '$.id'}, 'title': {'json': '$.title'},
            'available_languages': {'json': '$.translations[*]', 'all': True}}},
    }
    runtime = RecipeRuntime(package(tmp_path, manifest=manifest, recipes={**copy.deepcopy(RECIPES), 'search': recipe}), MemoryFetcher({
        'https://books.example/translations?query=book': (200, json.dumps({'data': [
            {'id': 'book', 'title': 'Book', 'originalLanguage': 'ja', 'translations': ['en', 'ar', 'en', 'not a code']}
        ]}))}))
    result = run(runtime, 'search', query='book')
    assert result.entries[0].language is None
    assert result.entries[0].available_languages == ['en', 'ar']


def test_a_page_with_more_items_than_the_cap_is_never_complete(tmp_path, monkeypatch):
    """Found 2026-10-07: a 12,786-link index was cut at the cap and still reported complete."""
    from oneshelf.plugins import runtime as runtime_module
    monkeypatch.setattr(runtime_module, "MAX_ITEMS_PER_PAGE", 3)
    units = {"units": [{"id": f"u{i}", "title": f"Unit {i}"} for i in range(5)]}
    rt = RecipeRuntime(package(tmp_path), MemoryFetcher({
        "https://books.example/api/work/42/units": (200, json.dumps(units))}))
    result = run(rt, "catalog", listing_key="42")
    assert [u.unit_key for u in result.units] == ["u0", "u1", "u2"]
    assert not result.complete
    assert any("only the first 3" in i.detail for i in result.evidence.issues)


def test_a_page_at_the_cap_is_still_complete(tmp_path, monkeypatch):
    from oneshelf.plugins import runtime as runtime_module
    monkeypatch.setattr(runtime_module, "MAX_ITEMS_PER_PAGE", 5)
    units = {"units": [{"id": f"u{i}", "title": f"Unit {i}"} for i in range(5)]}
    rt = RecipeRuntime(package(tmp_path), MemoryFetcher({
        "https://books.example/api/work/42/units": (200, json.dumps(units))}))
    assert run(rt, "catalog", listing_key="42").complete


def _position_catalog(api="1.2", template="{listing_key}.{position}|{item}"):
    manifest = copy.deepcopy(MANIFEST)
    manifest["api"] = api
    catalog = copy.deepcopy(RECIPES["catalog"])
    catalog["extract"] = {
        "items": {"json": "$.lengths[*]"},
        "fields": {"unit_key": {"template": template, "required": True,
                                "transforms": [{"regex_extract": {"pattern": r"^(.+\.[0-9]+)\|[1-9][0-9]*$", "group": 1}}]},
                   "title": {"template": "{position}"}},
    }
    return manifest, {**copy.deepcopy(RECIPES), "catalog": catalog}


def test_an_item_s_position_identifies_it_when_the_source_gives_nothing_else(tmp_path):
    """A list of chapter lengths: the chapter is where it stands (Sefaria's content counts)."""
    manifest, recipes = _position_catalog()
    rt = RecipeRuntime(package(tmp_path, manifest=manifest, recipes=recipes), MemoryFetcher({
        "https://books.example/api/work/Genesis/units": (200, json.dumps({"lengths": [31, 25, 0, 26]}))}))
    result = run(rt, "catalog", listing_key="Genesis")
    # Position counts every item the source lists, so an empty chapter keeps the numbering of the rest.
    assert [(u.unit_key, u.raw_title) for u in result.units] == [("Genesis.1", "1"), ("Genesis.2", "2"),
                                                                  ("Genesis.4", "4")]


def test_position_continues_across_pages(tmp_path):
    manifest, recipes = _position_catalog()
    recipes["catalog"]["inputs"] = ["listing_key", "page"]
    recipes["catalog"]["request"]["url"] = "{base_url}/api/work/{listing_key:path}/units?page={page}"
    recipes["catalog"]["pagination"] = {"mode": "page_number", "start": 1, "max_pages": 5, "stop_when": "empty_items"}
    base = "https://books.example/api/work/Genesis/units?page="
    rt = RecipeRuntime(package(tmp_path, manifest=manifest, recipes=recipes), MemoryFetcher({
        base + "1": (200, json.dumps({"lengths": [3, 4]})), base + "2": (200, json.dumps({"lengths": [5]})),
        base + "3": (200, json.dumps({"lengths": []}))}))
    assert [u.unit_key for u in run(rt, "catalog", listing_key="Genesis").units] == [
        "Genesis.1", "Genesis.2", "Genesis.3"]


def test_position_needs_api_12(tmp_path):
    from oneshelf.plugins.package import PackageError
    manifest, recipes = _position_catalog(api="1.1")
    with pytest.raises(PackageError, match=r"\{position\} need api '1.2'"):
        package(tmp_path, manifest=manifest, recipes=recipes)


def test_position_is_only_known_in_a_list(tmp_path):
    from oneshelf.plugins.package import PackageError
    manifest = copy.deepcopy(MANIFEST)
    manifest["api"] = "1.2"
    manifest["capabilities"] = ["search", "catalog", "work"]
    work = {"capability": "work", "inputs": ["listing_key"],
            "request": {"url": "{base_url}/work/{listing_key:path}"}, "response": {"format": "html"},
            "extract": {"fields": {"title": {"template": "Book {position}", "required": True}}}}
    with pytest.raises(PackageError, match=r"unknown names \['position'\]"):
        package(tmp_path, manifest=manifest, recipes={**copy.deepcopy(RECIPES), "work": work})


def test_a_template_may_not_use_a_name_it_does_not_have(tmp_path):
    """Found 2026-10-07: template names were never checked, and an unknown one rendered nothing at run time."""
    from oneshelf.plugins.package import PackageError
    recipes = copy.deepcopy(RECIPES)
    recipes["search"]["extract"]["fields"]["cover_url"] = {"template": "https://books.example/{cover_id}.jpg"}
    with pytest.raises(PackageError, match=r"unknown names \['cover_id'\]"):
        package(tmp_path, recipes=recipes)


def test_a_key_that_is_a_short_path_keeps_its_slashes_with_the_segments_encoder(tmp_path):
    """MEK's items live at /00500/00597/: the key is a path, and its "/" must reach the URL as "/"."""
    manifest = copy.deepcopy(MANIFEST)
    manifest["api"] = "1.2"
    recipes = copy.deepcopy(RECIPES)
    recipes["catalog"]["request"]["url"] = "{base_url}/items/{listing_key:segments}/units"
    rt = RecipeRuntime(package(tmp_path, manifest=manifest, recipes=recipes), MemoryFetcher({
        "https://books.example/items/00500/00597%20b/units": (200, json.dumps({"units": [{"id": "u1"}]}))}))
    assert [u.unit_key for u in run(rt, "catalog", listing_key="00500/00597 b").units] == ["u1"]


@pytest.mark.parametrize("key", ["../etc", "a/../b", "/root", "trailing/", "a//b", ".", "a/./b"])
def test_the_segments_encoder_refuses_anything_but_plain_segments(key):
    from oneshelf.plugins.templates import TemplateError, render
    with pytest.raises(TemplateError):
        render("{base_url}/items/{listing_key:segments}", {"listing_key": key}, base_url="https://books.example")


def test_the_segments_encoder_needs_api_12(tmp_path):
    from oneshelf.plugins.package import PackageError
    recipes = copy.deepcopy(RECIPES)
    recipes["catalog"]["request"]["url"] = "{base_url}/items/{listing_key:segments}/units"
    with pytest.raises(PackageError, match="segments encoder need api '1.2'"):
        package(tmp_path, recipes=recipes)


def test_a_form_value_is_sent_as_it_is_and_encoded_once_by_the_client(tmp_path):
    """Found 2026-10-07 on MEK: "{query}" in a form was percent-encoded before the client form-encoded the
    body, so "Egri csillagok" arrived as "Egri%20csillagok" and found nothing."""
    recipes = copy.deepcopy(RECIPES)
    recipes["search"]["request"] = {"method": "POST", "url": "{base_url}/search",
                                    "form": {"q": "{query}", "exact": "{query:url}", "size": "50"}}
    recipes["search"]["inputs"] = ["query"]
    recipes["search"]["pagination"] = {"mode": "none"}
    fetcher = MemoryFetcher({"https://books.example/search": (200, search_page(("Egri csillagok", 7)))})
    rt = RecipeRuntime(package(tmp_path, recipes=recipes), fetcher)
    assert [i.title for i in run(rt, "search", query="Egri csillagok").items] == ["Egri csillagok"]
    assert fetcher.requests[0].form == {"q": "Egri csillagok", "exact": "Egri%20csillagok", "size": "50"}


# -- a window of pages (Discover reads a list one page at a time) ------------------------------------------

def test_a_page_window_reads_only_those_pages(tmp_path):
    routes = {S + str(p): (200, search_page((f"T{p}", p))) for p in range(1, 6)}
    fetcher = MemoryFetcher(routes)
    result = asyncio.run(RecipeRuntime(package(tmp_path), fetcher).run("search", {"query": "moon"}, pages=(2, 1)))
    assert [r.url for r in fetcher.requests] == [S + "3"]
    assert [i.listing_key for i in result.items] == ["3"]


def test_a_page_window_without_a_page_number_keeps_the_recipe_s_own_paging(tmp_path):
    routes = {S + str(p): (200, search_page((f"T{p}", p))) for p in range(1, 6)}
    fetcher = MemoryFetcher(routes)
    asyncio.run(RecipeRuntime(package(tmp_path), fetcher).run("search", {"query": "moon"}))
    assert len(fetcher.requests) == 5


@pytest.mark.parametrize("pages", [(-1, 1), (0, 0), (0, 99), (10_000, 1)])
def test_a_page_window_is_bounded(tmp_path, pages):
    runtime = RecipeRuntime(package(tmp_path), MemoryFetcher({}))
    with pytest.raises(CapabilityError) as raised:
        asyncio.run(runtime.run("search", {"query": "moon"}, pages=pages))
    assert raised.value.category == "invalid_input"


def test_a_list_that_only_links_forward_cannot_start_in_the_middle(tmp_path):
    recipes = copy.deepcopy(RECIPES)
    recipes["search"]["pagination"] = {"mode": "next_link", "max_pages": 3, "next": {"css": "a.next::attr(href)"}}
    runtime = RecipeRuntime(package(tmp_path, recipes=recipes), MemoryFetcher({}))
    with pytest.raises(CapabilityError) as raised:
        asyncio.run(runtime.run("search", {"query": "moon"}, pages=(1, 1)))
    assert raised.value.category == "unsupported"


# -- a page that says it is the last one (API 1.5) ----------------------------------------------------------

def last_page_package(tmp_path, *, api="1.5", **pagination):
    recipes = copy.deepcopy(RECIPES)
    recipes["search"]["pagination"] = {"mode": "page_number", "start": 1, "max_pages": 5, "step": 2,
                                       "stop_when": "no_next", "next": {"css": "a.next::attr(href)"}, **pagination}
    return package(tmp_path, manifest={**copy.deepcopy(MANIFEST), "api": api}, recipes=recipes)


NEXT = "<a class='next' href='/search?page=2'>2</a>"


def test_the_last_page_ends_a_numbered_list_without_asking_for_an_empty_one(tmp_path):
    fetcher = MemoryFetcher({S + "1": (200, search_page(("Moon", 1), ("Moonlight", 2)) + NEXT),
                             S + "2": (200, search_page(("Moonrise", 3)))})
    result = run(RecipeRuntime(last_page_package(tmp_path), fetcher), "search", query="moon", page=1)
    assert len(result.entries) == 3 and result.complete
    assert result.evidence.stop_reason == "last_page"
    assert [r.url for r in fetcher.requests] == [S + "1", S + "2"]


def test_a_full_page_without_a_next_link_is_not_believed_to_be_the_last(tmp_path):
    """The site renamed its page links: the list costs one more request, it is not cut short."""
    fetcher = MemoryFetcher({S + "1": (200, search_page(("Moon", 1), ("Moonlight", 2))),
                             S + "2": (200, search_page(("Moonrise", 3), ("Moonset", 4))),
                             S + "3": (200, search_page())})
    result = run(RecipeRuntime(last_page_package(tmp_path), fetcher), "search", query="moon", page=1)
    assert len(result.entries) == 4 and result.complete
    assert result.evidence.stop_reason == "empty_page" and len(fetcher.requests) == 3


def test_a_short_page_with_a_next_link_goes_on(tmp_path):
    fetcher = MemoryFetcher({S + "1": (200, search_page(("Moon", 1)) + NEXT), S + "2": (200, search_page())})
    result = run(RecipeRuntime(last_page_package(tmp_path), fetcher), "search", query="moon", page=1)
    assert len(fetcher.requests) == 2 and result.evidence.stop_reason == "empty_page"


def test_a_numbered_list_that_ends_on_its_last_page_needs_api_15_and_a_page_size(tmp_path):
    from oneshelf.plugins.package import PackageError
    with pytest.raises(PackageError, match="needs api '1.5'"):
        last_page_package(tmp_path, api="1.4")
    with pytest.raises(PackageError, match="step"):
        last_page_package(tmp_path, step=None)
    with pytest.raises(PackageError, match="next selector"):
        last_page_package(tmp_path, next=None)


# -- values of one item (API 1.5) -----------------------------------------------------------------------------

def item_values_package(tmp_path, *, api="1.5", **extract):
    recipes = copy.deepcopy(RECIPES)
    recipes["search"]["extract"].update({"item_values": {"slug": {"css": "a::attr(href)"}, "art": {"css": "img::attr(alt)"}}},
                                        **extract)
    recipes["search"]["extract"]["fields"]["url"] = {"template": "https://site.example{slug}?art={art}"}
    return package(tmp_path, manifest={**copy.deepcopy(MANIFEST), "api": api}, recipes=recipes)


def test_a_field_may_be_composed_of_several_parts_of_its_own_item(tmp_path):
    """Each item reads its own parts; one that lacks a part has no address, never its neighbour's or half of one."""
    page = (search_page(("Moon", 1), ("Moonlight", 2), ("Moonrise", 3)))
    first, second, third = page.split("</a>", 2)
    page = first + "<img alt='x1'></a>" + second + "</a>" + third.replace("</a>", "<img alt='x3'></a>", 1)
    fetcher = MemoryFetcher({S + "1": (200, page), S + "2": (200, search_page())})
    entries = run(RecipeRuntime(item_values_package(tmp_path), fetcher), "search", query="moon", page=1).entries
    assert [bool(e.url) for e in entries] == [True, False, True]
    assert entries[0].url.endswith("?art=x1") and entries[2].url.endswith("?art=x3")


def test_item_values_need_api_15_and_names_of_their_own(tmp_path):
    from oneshelf.plugins.package import PackageError
    with pytest.raises(PackageError, match="need api '1.5'"):
        item_values_package(tmp_path, api="1.4")
    with pytest.raises(PackageError, match="already name something else"):
        item_values_package(tmp_path, values={"slug": {"css": "title::text"}})


@pytest.mark.parametrize("status,category", [(401, "access_refused"), (403, "access_refused"), (404, "not_found"),
                                             (418, "unexpected_response"), (503, "server_error")])
def test_a_public_page_that_is_refused_says_so(tmp_path, status, category):
    """Standard Ebooks closed its catalogue feed to non-members in 2026: a 401 on a source without accounts."""
    result = run(RecipeRuntime(package(tmp_path), MemoryFetcher({S + "1": (status, "no")})), "search", query="moon", page=1)
    assert [i.category for i in result.evidence.issues] == [category] and not result.complete
