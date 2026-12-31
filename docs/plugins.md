# Declarative sources and the Adapter Generator

How a `.osp` package is written, what the runtime will and will not do with it, and how the generator
produces and repairs one. Authority: Master §9–12, §41.

## 1. A package is data, not code

An `.osp` is a ZIP with a fixed shape:

```
manifest.yaml          identity, capabilities, the domains it may reach
source.yaml            base URL, URL patterns, rate limits, timeouts
recipes/<capability>.yaml
tests/tests.yaml       cases with fixtures — mandatory
tests/fixtures/…       captured pages the cases run against, offline
```

There is no executable code anywhere in a package, and none is ever run. YAML is parsed with a restricted
loader, regular expressions are RE2 (linear time, bounded), selectors are validated at install time, and
transforms come from a fixed list. A package that tries to smuggle code, an unbounded pattern, a path
payload or an undeclared domain is rejected before it is installed.

## 2. Manifest

```yaml
schema: oneshelf.osp/1
id: oneshelf.example            # lowercase, dotted
name: Example
version: 1.0.0
api: '1.0'
capabilities: [search, work, catalog, reader]     # each needs a recipe
network:
  domains: [api.example.com]                      # the source itself
  cdn_domains: ['*.media.example.com']            # media hosts; wildcards allowed
  allow_http: false
auth:                                             # optional
  login_url: https://example.com/login
  session_domains: [example.com]
  optional_for: [catalog, reader]
defaults:
  language: en
```

Permissions are derived from this, never declared separately: `network:domain:…`, `network:cdn:…`,
`network:http`, `browser:<capability>`, `session:required|optional:<capability>`. The user approves that exact
list at install time, and a version that asks for more must be approved again.

API 1.1 adds optional `available_languages` to search, discovery and work results. Extract this with
`all: true` when a listing offers multiple reading translations. The returned codes become explicit
source/language choices; `language` remains the single-language fallback for older adapters. An empty
list means no available translations, and the work's original language must not stand in for one.
Adapters using this field must declare `api: '1.1'` so older Core versions reject them cleanly.

API 1.2 adds **text reading units** (section 3a) and the `{position}` template name (section 3). Unlike 1.1, this one is enforced per feature: a package
that extracts a reader `html` field, sets `markup` on any field, or uses the `text_contains` /
`min_text_chars` test checks is refused unless it declares `api: '1.2'` or newer.

### Rate limits, a burst, and a separate budget for resources (API 1.4)

`source.yaml` declares how hard the source may be asked. API 1.4 adds two optional fields, `burst` and `resources`;
a package that uses either must declare `api: '1.4'` or newer.

```yaml
rate_limit:
  requests_per_minute: 20        # 1..600; the spacing between any two requests is 60 / this
  concurrency: 1                 # 1..4 at once
  burst: 3                       # optional, API 1.4: 1..4, default 1
  resources:                     # optional, API 1.4: images and files (covers, pages, downloads)
    requests_per_minute: 120     # 1..600
    concurrency: 3               # 1..6
```

- **`burst`** sizes a token bucket for the site's own pages, refilled at `requests_per_minute`. With the default of 1
  every request waits a full spacing (60 / rpm seconds), which some sites require (arXiv's API terms: one request
  every three seconds). A site that tolerates a short burst may declare one, so opening a work (its details and
  catalogue) and its first pages start together instead of three seconds apart. The long-run rate stays the declared
  one. Background work (read-ahead, Follow, health) never takes the last token, so the page a person turns to is not
  left waiting behind it. A burst never starts faster than the host ceiling below, and a host that has answered 429
  or 503 gets one start per (lengthened) spacing whatever the burst.
- **`resources`** is a budget of its own for images and files. Without it, a source's images and files share its one
  budget, exactly as before API 1.4: a reader page on a CDN waits behind the spacing chosen for the site's own pages.

Both make a source faster, so both need evidence in review of what the site or its CDN allows
(`docs/review-policy.md` in OneShelf-Adapters, "Honest rate limits").

What Core does whatever a package declares (`backend/oneshelf/net/governor.py`), so that reading never costs the
person their address:

- never more than ten request starts a second to any one host, and every spacing carries a small random
  lengthening (never a shortening);
- each host has its own backoff: a 429 or 503 doubles that host's spacing (up to 32 times) and a 403 adds half
  again; successes win it back a little at a time. A `Retry-After` stops the whole source until it has passed;
- five failures in a row open a circuit for the host: nothing is sent to it for 30 seconds, doubling on each
  reopening up to ten minutes;
- while a host is under pressure, read-ahead work for it (covers, page prefetch, next-chapter warming) is held
  back at once instead of queued, and never counts against the source's health.

`GET /api/diagnostics/traffic` shows the counters per source and host.

## 3. Recipes

One file per capability. A recipe is a request plus an extraction:

```yaml
capability: search
inputs: [query, offset]          # from: query, page, offset, cursor, listing_key, unit_key, url, language
request:
  url: "{base_url}/search?q={query}&start={offset}"
  headers: {Accept: application/json}
  fetch: http                    # or browser, if the manifest declares it for this capability
  auth: none                     # none | optional | required, matching manifest.auth
response:
  format: json                   # or html (which also parses XML feeds such as Atom and OPDS)
extract:
  values:                        # optional: read once per page, usable by templates
    base: {json: "$.baseUrl"}
  items: {json: "$.data[*]"}     # omit for single-object capabilities such as work
  order: source_listed           # or reverse, when the site lists newest first
  fields:
    listing_key: {json: "$.id", required: true}
    title: {json: "$.attributes.title[*]", required: true}
    cover_url: {template: "{base}/covers/{item}.jpg"}
pagination:
  mode: offset                   # none | page_number | offset | next_link
  start: 0
  step: 20
  max_pages: 5
  stop_when: total_count
  total: {json: "$.total"}
```

`stop_when` says how a list proves that it is finished: `empty_items` (a page with nothing on it), `total_count`,
`not_found`, or `no_next` (the page shows no link to another; `next` finds that link). With `page_number` and `offset`,
`no_next` needs `api: '1.5'` and a `step` (how many items a full page has), and saves the request for an empty page past
the end. A page that is full but shows no next link is not believed to be the last: the next page is asked for, so a site
that changes its markup costs one request rather than half the list.

Field values come from exactly one of `css`, `xpath`, `json` or `template`, optionally through a transform
pipeline (`trim`, `extract_number`, `normalize_arabic`, `html_decode`, `url_decode`, `base64_decode`,
`normalize_url`, `parse_date`, `replace`, `regex_extract`, `regex_replace`, `split`, `join`).

Two rules exist because real sources need them, and neither widens the security boundary:

- **Templates** compose a value from document-level `values`, the current `item` and the recipe's inputs.
  MangaDex returns a base URL, a hash and bare filenames; the page URLs are built from those three.
  A template whose parts are missing yields nothing rather than half a URL, and a name a template cannot
  have is refused when the package is validated. In a list, `{position}` (API 1.2) is the item's 1-based
  place in the whole list, across pages — for a source whose only identity for an entry is where it stands,
  such as Sefaria's list of chapter lengths (`{listing_key}.{position}` is chapter *n*).
  `item_values` (API 1.5) reads named values from each item, for a field made of several of its parts:
  MangaDex's search builds a cover's address from the item's id and its file name, which saves a request for
  every work's own page.
- **`{url}` as the whole request** lets a recipe follow a URL the source's own catalogue produced (§8). The
  egress policy still decides whether that URL may be fetched, so an adapter cannot be steered elsewhere.
- **`{key:segments}`** (API 1.2) puts a key that is itself a short path (`00500/00597`, `work/chapter`) into
  the URL with its `/` kept and each segment percent-encoded. An empty, `.` or `..` segment is refused, so a
  key cannot leave the path the recipe gives it. `{key}` and `{key:path}` encode the whole value as one
  component, `/` included.

Field names are fixed per capability (for example `catalog` accepts `unit_key`, `title`, `number`, `volume`,
`unit_type`, `url`, `release_date`), so a recipe cannot invent library concepts.

## 3a. Text reading units (API 1.2)

A `reader` recipe yields either image pages or text. It extracts exactly one of:

- `url` (with optional `page_label`): image pages, read in the page reader and downloaded as CBZ (books
  from a `downloads` recipe keep their own file format);
- `html` (with optional `title`): one text unit per item, read in the Book Reader and downloaded as a
  `text` asset (`.ostext`). That is a zip holding a `mimetype` entry (`application/vnd.oneshelf.text+zip`),
  `unit.json` and one sanitised HTML file per section. It is the source's own text, never converted to
  EPUB (Master §34.4).

```yaml
capability: reader
inputs: [unit_key]
request: {url: "{base_url}/w/api.php?action=parse&page={unit_key:url}&prop=text&format=json&formatversion=2"}
response: {format: json}
extract:
  items: {json: "$.parse"}
  fields:
    html: {json: "$.text"}          # a JSON string is markup already
    title: {json: "$.title"}
```

On an HTML response, `markup` returns markup instead of text. `markup: inner` gives what is inside the
matched element: `html: {css: "#chapter-body", markup: inner}`. `markup: outer` gives the element itself.
Use it with `all: true` and `join` to keep chosen blocks and leave a site's navigation out:

```yaml
html: {xpath: "//section/*[not(contains(@class, 'noexport'))]", markup: outer, all: true,
       transforms: [{join: {sep: ""}}]}
```

Core sanitises every unit before anything else sees it, and again before storing it (Master §27). It uses
nh3 with the allowlist of the Book Reader's EPUB sanitiser (`backend/oneshelf/text/sanitise.py`):

- **Kept:** text structure, ruby, tables, lists, and `dir`/`lang` attributes.
- **Removed with their content:** scripts, styles, embeds, forms, SVG and MathML.
- **Dropped:** event handlers and `style` attributes.
- **Links:** kept only as absolute http, https or mailto links. A relative link is resolved against the page
  it came from.
- **Images:** version 1 stores none. Each `<img>` is replaced by its alt text.

A reader result is one unit, however many items it has: a chapter that arrives verse by verse is read and
stored as one chapter, its items joined in order before it is split into sections. An item larger than
1 MiB, or one with no text left after sanitising, counts as a missing item and makes the result
incomplete; a whole unit is capped at 8 MiB. Long units are split into sections of about 16,000 characters at block boundaries.
Sections are what give the reader its progress, bookmarks and search, because the sandboxed frame cannot
report a scroll position. A unit's direction comes from its track's language (Arabic, Hebrew, Persian,
Urdu… run right to left), never from the interface language.

## 4. Packaged tests are mandatory

`tests/tests.yaml` declares cases with the fixtures they run against:

```yaml
cases:
- capability: search
  inputs: {query: dungeon}
  fixtures:
  - url: https://api.example.com/search?q=dungeon
    file: fixtures/search.json
  expect:
    min_items: 1
    fields_present: [listing_key, title]
    first: {listing_key: '84', title: 'Frankenstein'}
```

A text reader case can also check the first unit's sanitised text with `text_contains: "a phrase"` and
`min_text_chars: 200`. It also fails if the unit is not stable under sanitising.

They run offline during install (the Tested stage of Staged → Validated → Tested → Active). A package whose
own tests fail is not activated.

## 5. The generator

`POST /api/generator/drafts` with a URL from the site runs: static discovery → site mapping → capabilities →
`.osp` draft. It reports each capability as **Confirmed**, **Probable**, **Unknown** or **Unsupported**, and
says why — a page that builds itself with JavaScript is named as such instead of being guessed at.

- Only hosts that actually served content the adapter needs become permissions; ads and analytics hosts are
  listed as rejected.
- The preview is the Recipe Inspector: the recipes, the confidence, the permissions an install would request,
  and every fetch discovery made.
- **Generate is not Install.** Generate writes a validated `.osp`; installing is a separate call that approves
  permissions. A submission bundle can be written to disk; nothing is ever published. To contribute it,
  copy the bundle's files into `adapters/community/<id>/` in [OneShelf-Adapters](https://github.com/IPurplel/OneShelf-Adapters) and follow its
  CONTRIBUTING.md — generating, installing and publishing stay separate steps.
- **Repair** diagnoses the installed adapter against the live site, re-discovers, shows a selector diff, writes
  a new version and validates it. Activation is another explicit call, and a repair that cannot be validated is
  refused so the working adapter stays in place.

For a site that genuinely cannot be expressed — proprietary encrypted or signed behaviour — the honest answers
are *Unsupported by Declarative Adapter* and *Native Adapter Review Required*. Do not force a hack.

## 6. The shipped suite

`backend/plugins/official/` holds the packages that ship with OneShelf, and
`docs/source-capability-ledger.md` records what each one was actually verified to do, what is missing and
why. `backend/testsource/` is the OneShelf Test Source: a local, deterministic source for failure and recovery
testing (rate limits, 500s, session expiry, corrupt media, interrupted downloads, catalogue collapse), enabled
only when `ONESHELF_DEV_TEST_SOURCE=1`.

### How the shipped suite is installed

Nobody installs these by hand. On a **fresh library**, the first start builds each package in
`backend/plugins/official/` with the same deterministic builder a developer uses, and installs it through
`PluginManager.install_file` — the full pipeline, packaged tests included — as `trust_label = official`,
`channel = bundled`. The result is recorded in `bundled_plugins`, and a marker in `app_meta` records that the
bootstrap has run.

After that:

| Situation | What happens on the next start |
|---|---|
| Nothing changed | Nothing. The package is recognised as already installed; no tests are re-run |
| A newer version ships, same permissions | Installed through the normal update path; the previous version is kept for rollback |
| A newer version asks for more permissions | **Waits for review.** The approved version keeps working; nothing new is approved |
| The person disabled it | Left alone — and not updated, because installing a version would re-enable it |
| The person removed it | Left alone, for good. The plugin row kept after uninstall is the evidence |
| The person reinstalled it by hand | Theirs. It is never updated for them |
| It failed to install | Recorded with its reason and raised in Needs Attention. Retried only when the bundled package changes. The library starts normally (§3.3) |
| An existing library already had official sources | Recorded as skipped. Nothing is added automatically |

Permissions are approved without a review only on that first install, for the adapters exactly as shipped,
because the owner chose that. The permission model is otherwise unchanged for bundled adapters.

To change a shipped adapter, bump its `version` in `manifest.yaml`. The builder is deterministic, so the same
sources are always the same bytes; different content under the same version is refused rather than guessed at.

## 7. OneShelf-Adapters and the Source Registry

Adapters are developed in their own repository, **[IPurplel/OneShelf-Adapters](https://github.com/IPurplel/OneShelf-Adapters)**: sources, packaged
tests, contribution guide, review policy, CI, and the published **Source Registry**. OneShelf reads that
Registry over HTTPS — there is no Git checkout, submodule or build step at runtime:

```
adapter source → PR → CI (pinned OneShelf tooling) → maintainer review → merge
  → Registry build (canonical builder, packaged tests) → signing where the tier requires it
  → verification → published on the `registry` branch
  → OneShelf: Sources → Source Registry → review → PluginManager validation, hash, signature,
    permissions → install
```

A merge is governance, not runtime trust: every later layer still applies.

**Default Registry:** `https://raw.githubusercontent.com/IPurplel/OneShelf-Adapters/registry/index.json` (set by Compose and `.env.example`; `ONESHELF_REGISTRY_URL=` switches it off).
Adapter updates reach existing installations through it without a new OneShelf release. The Registry is
read only when the Sources screen is opened — there is no background polling.

**The old default still works.** Before the move, `.env.example` shipped `https://raw.githubusercontent.com/IPurplel/OneShelf/main/registry/index.json`. `update.sh` never rewrites
`.env`, so the container start (`deploy/container_start.py`) reads exactly that value as the new default,
for the process only. Any other value is used as configured. The application itself carries no Registry
host (INV-29), which is why the translation lives in deployment. Running from source, set the new URL
yourself. The former in-repository `registry/` snapshot has been removed.

### Trust tiers — first-party trust (owner decision, 2026-09-21)

| OneShelf-Adapters tier | Registry label | From the first-party Registry | From any other Registry |
|---|---|---|---|
| `adapters/official/` | `official` | **Official** | Community — unless a locally trusted key signs it |
| `adapters/verified-community/` | `verified_community` | **Verified Community** | Community — unless a locally trusted key signs it |
| `adapters/community/` | `community` | Community | Community |

The **first-party Registry** is the one named in `ONESHELF_FIRST_PARTY_REGISTRY_URL` (Compose and
`.env.example`: `https://raw.githubusercontent.com/IPurplel/OneShelf-Adapters/registry/index.json`). Only when `ONESHELF_REGISTRY_URL` is *exactly* that URL are its tiers trusted,
because OneShelf-Adapters controls them: the tier comes from the directory, which only a maintainer-reviewed
change can move an adapter into; nothing inside an adapter sets it; CI validates every package. Pointing the
Registry anywhere else — or emptying the first-party setting — returns to the safer rule: a claimed Official or
Verified Community label counts only with a valid signature from a key in `ONESHELF_REGISTRY_TRUSTED_KEYS`.

**Signatures are optional** for the first-party Registry. Ed25519 remains supported as stronger evidence
anywhere: a valid signature from a trusted key is shown as *Official · Signed* / *Verified Community · Signed*,
and an invalid signature from a trusted key is refused outright, first-party or not. The screen never says
Signed or verified for an unsigned entry. Every other safeguard is unchanged: HTTPS and the egress policy,
package paths confined to the index's directory, sha256 bound to the review, packaged tests, permission review.

The API reports the basis of each trust decision — `trust_basis`: `signature`, `first_party` or `none`.

*History:* until 2026-09-21 a signature was required for any Official or Verified Community trust, and the
Registry was published as an "unsigned preview" read as Community. The owner replaced that requirement with
repository-governed first-party trust (REL-26); REL-14 and REL-24 record the change.

### What Sources → Source Registry does

Core reads optional `Source · Category · LANG` labels from adapter manifest names using the same 15
categories and language grammar as OneShelf-Adapters' `docs/adapter-labels.md`. The Registry index may
carry validated `category` and `languages` for each entry; older indexes fall back to parsing the name.
Installed plugins store this metadata for Source Registry display and scoped search. A legacy adapter
without a valid label still installs and searches normally when no category filter is active; its
`defaults.language`, when present, remains available as language metadata. Plugin API 1.0 manifests
need no new fields. The search bar accepts `category:manga` and `lang:ar`, including both in one query.

Unchanged from before the move: each entry is set against the library (Installed, Install, Update,
Review update, Disabled · Update available, installed version newer, Requires a newer OneShelf); every
action opens a review (`POST /api/registry/review-package`) that downloads, hash-checks, validates and
packaged-tests the package without installing it; the install is bound to the reviewed sha256; a
Registry action makes the plugin `channel = registry`, which the bundled bootstrap never reclaims or
downgrades; removed sources are never reinstalled automatically; disabled sources stay disabled; new
permissions always wait for review. Adapters that OneShelf does not bundle install the same way.

### Network

Only `https://` (or a local `file://` mirror). Core's egress policy allows the index host alone, and every
package location must be a plain relative `.osp` path beneath the index's own directory — so the Registry
on `raw.githubusercontent.com` cannot point OneShelf at any other repository on that host. Redirects and DNS
answers are re-checked; index ≤ 5 MB, package ≤ 20 MB. Moving the Registry did not widen any of this.

### The bundled snapshot

`backend/plugins/official/` is a **release snapshot** of the Official adapters listed in its
`UPSTREAM.json` (`bundled`), which also records the OneShelf-Adapters commit it came from. First run installs
from it with no network access at all. It is never edited here:

```bash
cd backend
.venv/bin/python -m plugins.sync_snapshot --from ../../OneShelf-Adapters   # validates, tests, copies, records
git diff                                                                   # review, then commit yourself
```

Only allowlisted Official adapters are copied — Registry-only adapters stay out of the image. Adding one to
`bundled` is a Core release decision.

### Packages are the same bytes everywhere

The canonical builder stores entries uncompressed with fixed header fields, because zlib implementations
compress differently and a deflated package was reproducible on one platform only. OneShelf-Adapters' CI
rebuilds every published version on GitHub's runner and requires the exact published bytes. An
installation that already has a version never reinstalls it because a newer build packs it differently.

### Tooling for the adapter repository

`oneshelf.plugins.adapter_repo` (in the installed package) is what OneShelf-Adapters runs, from a Core
commit it pins: `check`, `check-all`, `reproducible`, `build-registry`, `verify-registry`, `public-key`.
Validation rules live here only.
