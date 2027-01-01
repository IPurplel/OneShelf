# OneShelf API

The HTTP surface as it exists today, with the auth boundary and the event stream.
Authority: Master §40; written from the routers in `backend/oneshelf/api/`.

## Conventions

- JSON in, JSON out. Errors are `{"error": {"code": "UPPER_SNAKE", "message": "a sentence for a person"}}`
  with a meaningful status: 401 unauthenticated, 403 refused, 404 unknown, 409 conflicting state,
  422 rejected input, 429 rate limited by a source, 502 the source failed. A cover or page prefetch that Core held
  back because the source's host is under pressure answers 503 with `Retry-After` (`SOURCE_BUSY`,
  `SOURCE_TEMPORARILY_UNAVAILABLE`). `SOURCE_FAILED` adds `"category"`
  (the engine's reason) beside the sentence, never inside it.
- `GET /api/works/{id}` units carry `download_state` (`queued` | `downloading` | `failed` | null, from the unit's
  latest job) and `size_bytes` (its files on this device, or null). `GET /api/home` Continue Reading items and a
  `continue_reading` hero carry a work-level `fraction` and `next_unit_id`.
- `GET /api/downloads` batches carry `label`, `created_at`, `total`, `works` (up to 3 `{work_id, title}`) and
  `works_total`; finished jobs in a batch's detail carry `storage_root_name`.
- `GET /api/follows` rows carry `source_name`; a follow never checked yet reads `checking`, not `degraded`, and is
  first checked within minutes. `GET /api/stats` counts the shelf and the files present on this device.
- A `download-failed:<unit>` notification is titled "<chapter> · <work>", its summary is a sentence, its payload is
  `{reading_unit_id, unit_id, work_id, track_id, source_id, category}`, and it resolves when that unit downloads.
- `GET /api/notifications` items carry `about`: `{work_title, unit: {title, number}, source_name, storage_root_name}`, the
  names behind the ids in `payload` as they are now, each null when the notice has none or it is gone. Word a notice
  from its `dedupe_key` kind, `payload` and `about`; `title` and `summary` are English.
- A notice about the library itself (a source, an update, storage, a failed backup) is in the lists of account managers
  only. Another person gets `source-auth:<source>` alone, and only while they follow something that source serves; for
  them it is never one that needs attention. Each item says so in `needs_attention`.
- `DELETE /api/units/{unit}/files` and `DELETE /api/works/{work}/files` answer `{deleted_files, freed_bytes}`;
  `POST /api/shelf/batch` accepts `delete_files`; `GET /api/shelf?view=downloaded` lists works with files here.
- Every state-changing request must be same-origin (`Origin` / `Sec-Fetch-Site`), and every request's `Host`
  must be allowlisted. Both are enforced before routing.
- Remote clients need the `oneshelf_remote` session cookie; loopback and genuine LAN clients do not.
  Only `POST /api/auth/sign-in/options` and `POST /api/auth/sign-in` are reachable remotely without it.
- After that, every request acts for one account (ADR 0006, [Accounts](#accounts-adr-0006)). Without one the answer is
  `401 PROFILE_REQUIRED`; what concerns the whole household is `403 MANAGER_REQUIRED` for everybody but managers.
  `backend/oneshelf/profiles/registry.py` says which routes those are; a route missing there is closed.
- A page sends `X-OneShelf-Profile: <account id>` (an EventSource adds `?profile=`) with the account it was loaded for.
  If this browser has since changed account the answer is `409 PROFILE_CHANGED` and nothing is done. The header never
  grants anything.
- Times are ISO-8601 UTC. Identifiers are opaque strings.

## Health and events

| Route | Purpose |
|---|---|
| `GET /api/health` | Liveness: status, schema version, how this client was classified. |
| `GET /api/ready` | Readiness: migrations applied, startup recovery finished, storage locations seen. Used by the container healthcheck. |
| `GET /api/diagnostics/traffic` | Requests sent to each source and host since start, what they answered (`ok`, `throttled`, `refused`…), time spent queueing, requests shed, and each host's current backoff penalty and circuit. Counters only: no URL, header or body. |
| `GET /api/events` | Server-sent events. One stream for progress and domain changes: downloads, catalogue refreshes, shelf, follows, notifications, health. Clients render from these rather than polling. An event that names a work goes only to the account it is about; what the household has to hear names none (`shelf.changed` with `files_deleted`, `download.job`). |

## Accounts (ADR 0006)

A profile is `{id, name, icon, color, is_manager, is_protected}`. Icons: `book`, `leaf`, `cat`, `rocket`, `moon`,
`star`, `coffee`, `crown`. Colours: `pine`, `sea`, `violet`, `rose`, `amber`, `clay`, `slate`, `sky`. Answers are
never cached. A name has 1 to 40 characters and is unique whatever its case or way of writing; a password is
optional and has 6 to 200 characters of any kind.

| Route | Purpose |
|---|---|
| `GET /api/profiles` | `{profiles, current, setup_required, can_create, manager_password_required, limit}`. Answers without an account. While there is a single account and it has no password, it is `current` for every browser. `manager_password_required`: a manager has no password yet, so creating an account would answer `409` for that reason; ask for the password first. |
| `POST /api/profiles/setup` `{name, icon, color, password?, remember?}` | Names the first account, once. From home, or by a manager. `409 ALREADY_SET_UP`. If the account already has a password, only whoever is signed in to it may name it, without sending another. |
| `POST /api/profiles` `{name, icon, color, password?, remember?, stay?}` | `201`, and this browser is signed in to the new account; a manager sends `stay: true` to remain where they are. `403 SIGN_UP_CLOSED` when a manager closed it, or for a remote device that is not a manager's. `409 SETUP_FIRST` while the first account has no name, `409 MANAGER_PASSWORD_REQUIRED` while a manager has no password, `409 NAME_TAKEN`, `409 PROFILE_LIMIT`. |
| `POST /api/profiles/{id}/select` `{password?, remember?}` | Signs this browser in. `remember` keeps it for 90 days since the last use, otherwise until the browser closes, 24 hours at most. `401 WRONG_PASSWORD` (with `locked: true` when a restored account waits for a manager to set a password), `404 PROFILE_NOT_FOUND`, `429 TOO_MANY_ATTEMPTS`. |
| `POST /api/profiles/sign-out` | `{signed_out: true}`. The session ends on the server too. |
| `PATCH /api/profiles/{id}` `{name?, icon?, color?, is_manager?}` | One's own look; a manager may edit anyone and decides who is a manager. `409 LAST_MANAGER`, `409 MANAGER_PASSWORD_REQUIRED` for making an account without a password a manager. |
| `PUT /api/profiles/{id}/password` `{current_password?, new_password}` | `current_password` is always that of whoever asks. Ends the account's other sessions. When a manager did it, the account finds a notice (`account-password`) with `payload` `{by, held, opened_at}`: `opened_at` lists when the account was opened since then, oldest first (the last 20). While `held` is true, until the account sets a password of its own, marking seen, clearing and cleanup pass it over. |
| `DELETE /api/profiles/{id}/password` `{current_password}` | Only one's own. `409 MANAGER_PASSWORD_REQUIRED` for a manager while other accounts exist. |
| `GET /api/profiles/{id}/deletion-summary` | `{works, quotes, notes, shelves}` that would go with the account. |
| `DELETE /api/profiles/{id}` `{current_password?}` | `{deleted: true}`. Takes what is personal; works, files and sources stay. |
| `GET /api/profiles/sessions` · `DELETE /api/profiles/sessions/{id}` | The browsers signed in to one's own account, and ending one: `{revoked}`. |
| `GET` · `PUT /api/profiles/settings` `{open_sign_up}` | Managers: whether people at home can make an account. |

**A manager has a password as soon as there is a second account**; one person alone needs none, and members may always
do without. Where the host command or a restore left a manager open in a house of several, that account can be entered
and read with, but every route for managers, every change to another account and deleting the account itself answer
`409 MANAGER_PASSWORD_REQUIRED` until it has set its own password.

`422 INVALID_PROFILE` and `422 INVALID_PASSWORD` say what to change. Five wrong passwords are free, then the account
waits 30 seconds, doubling up to 15 minutes, also across a restart; each device has a budget of its own besides. Each
wait is 15 minutes at most, but every further wrong guess starts another, and the right password is refused meanwhile
too: whoever keeps guessing can keep somebody from signing in for as long as they go on. Browsers already signed in stay.
`429 TOO_MANY_ATTEMPTS` carries `retry_after` in seconds and the `Retry-After` header.

## Sources and sessions (§9–13)

| Route | Purpose |
|---|---|
| `GET /api/sources` | Installed sources, versions, state, capabilities, permissions. `health` is the one word of `health/state` (`healthy`, `unknown` while nothing was asked of it, `rate_limited`, `reconnect_required`, `catalog_suspicious`, `degraded`, `unavailable`), read from what is on record: the list asks no site and writes nothing. |
| `POST /api/sources/uploads` · `POST /api/sources/install` | Upload an `.osp`, review it, then install with approved permissions. |
| `POST /api/sources/{id}/approve` · `/disable` · `/enable` · `/rollback` · `DELETE /api/sources/{id}` | Lifecycle, including rollback to the previous version. |
| `GET|DELETE /api/sources/{id}/session` · `POST /api/sources/{id}/session/validate` | Source session state, disconnect, re-check. |
| `POST /api/sources/{id}/login` · `GET /api/logins/{id}/frame` · `POST /api/logins/{id}/{input,complete}` · `DELETE /api/logins/{id}` | Use My Session: a screencast login in a Core-owned browser. Raw passwords are never stored. `409 LOGIN_UNAVAILABLE` also when no browser can be started on the machine. |
| `GET /api/sources/{id}/health` · `GET /api/sources/{id}/health/state` | Capability health signals and the current state with hysteresis. |
| `GET /api/registry[?refresh=true&category=Manga&language=AR]` | The Registry set against the library: per plugin `version`, `category` (nullable), `languages` (ordered codes or `Multi`), `trust_label` (claimed), `signed` (a trusted signature verified), `trust_basis` (`signature` | `first_party` | `none`), `effective_trust`, `api`, `state` (`installed`, `available`, `update_available`, `pending_review`, `installed_newer`, `incompatible`), `installed_version`, `plugin_state`, `channel`, `installed_trust`. Repeat `category` or `language` to select several values; `Multi` matches any language. `{"configured": false}` when none is set; **502 `REGISTRY_UNAVAILABLE`** when it cannot be read. Reading changes nothing. |
| `POST /api/registry/review-package` `{plugin_id, version?}` | Downloads, hash-checks, validates and packaged-tests the package without installing it: `permissions`, `added_permissions`, `tests_passed`, `test_failures`, `effective_trust`, `sha256`, `state`. 422 `REVIEW_REJECTED` (bad hash or signature, requires a newer OneShelf, invalid package). |
| `POST /api/registry/install` `{plugin_id, version?, approved_permissions, sha256?}` | Installs or updates through the normal pipeline; with `sha256` (from the review) it is refused unless the package is still exactly those bytes. Approves a version already waiting for review when its stored bytes match. The plugin becomes `channel = registry`. |

## Discovery, identity and catalogues (§5–8)

| Route | Purpose |
|---|---|
| `GET /api/search?q=…[&category=Manga&language=AR]` | Local-first search as SSE: `local` → `partial` → `complete`. Repeat either scope parameter to select several values. Only matching installed searchable sources run; an adapter with no category matches only unscoped category searches, while `Multi` matches any language. Updates include scoped `sources_total` and unscoped `sources_available`, and for each source `pending`, `done` (with `complete`) or `failed`; an answer that was kept also reads `done`, since anything else would say that somebody searched for it before. Never blocks on a slow source. |
| `POST /api/search/retry` `{query, source_id, categories?, languages?}` · `POST /api/resolve-url` · `GET /api/home` | Retry one source within the same scope, open a source URL directly, the Home surface. |
| `POST /api/listings/bind` | Bind a source listing to a Work (creating one when needed): `{listing_id, work_id, track_id}`. A listing that is in a Work already stays there, whatever `work_id` was sent, unless a manager asks; `work_id` in the answer says where it is. The same holds for `open` and `download` below. |
| `POST /api/listings/open` | Open one search result: bind it and bring its details and catalogue. With `defer: true` it returns at once; details follow in the background with a `work.changed` event, to whoever opened it and nobody else, and the Work page asks for its catalogue. |
| `POST /api/listings/download` | Keep a search result in one tap: bind it, bring its catalogue if the library has none, and queue every available unit not already downloaded. Returns `queued` and `batch_ids`; `409 DOWNLOAD_UNSUPPORTED` for a read-only source, `409 NO_STORAGE_LOCATION` before a storage location exists. Search results mark such listings `downloadable`. |
| `GET /api/tracks/{id}/catalog` · `POST /api/tracks/{id}/catalog/refresh` · `/trust` | Catalogue state, a refresh, and "Trust This Catalog" for a suspicious one. A refresh always asks the source; with `{"first": true}` (the Work page's own first look) it may use the page the source sent within the last minute. |
| `POST /api/mappings/{merge,split,unlink,never-match}` | Durable user decisions about identity; they always win over source refreshes. They move everybody's reading positions or take a source away from everybody, so they are for managers. |
| `GET /api/discover/sources` | Sources that can be browsed, with the lists each offers (`latest`, `trending`), and `all_off`: there are sources, and every one is switched off. See ADR 0004. |
| `GET /api/discover/list?source=…&kind=latest\|trending&page=1..50` | One page of a source's own list, grouped into Works like search results, each with `on_shelf`. Returns `has_more` and `cached`. `422 INVALID_FEED`, `404 SOURCE_UNAVAILABLE`, `429 RATE_LIMITED`, `502 SOURCE_FAILED` (with `category`). |
| `GET /api/covers?source=…&url=…` · `?source=…&listing_key=…[&language=…]` `[&w=240\|480\|1080]` `[&now=1]` | A cover, through the source's own network policy, and kept on this device after the first time. `w` asks for a display width (WebP, never enlarged); without it the source's own file (over 4 MB, a picture 1080 wide; over 16 MB or 40 megapixels, `413`). `now=1` is for a work's own page: the cover takes its turn beside that page's other requests, not after its chapter list. Answers `ETag` / `304`. `422 INVALID_URL`, `422 INVALID_SIZE`, `403`/`502 COVER_UNAVAILABLE`, `413 COVER_TOO_LARGE`, `415 NOT_AN_IMAGE`, `429 RATE_LIMITED`, `503 SOURCE_BUSY` with `Retry-After` while the source is under pressure. |
| `POST /api/covers/kept` `{covers: [path, …]}` (at most 100) | `{kept: [path, …]}`: which of these cover paths are already on this device. Asks no source. |
| `GET /api/discover/random?from=sources[&source=…]` · `?from=library[&mood=…][&content_type=…][&exclude=<work id>,<work id>…]` | A surprise: a work from a source's list that is not on the shelf (`reason`: source and list), or, from the shelf, what to read for a `mood`: `continue` (started, most recently read first; `reason.remaining` chapters left), `short` (few chapters left, a one-shot or a paper; `reason.remaining`), `light` (a comic; `reason.content_type`) or `fresh` (the default: not started yet). `exclude` lists works already shown; `more` says whether another is left. `{"item": null, "reason": null, "more": false}` when there is none. |

## Downloads and reading (§16–19, §26–27)

Files belong to the household; the download list is each person's own, what their follows fetched included. A manager
sees and controls everybody's: `mine` says whether this account asked for a batch, `may_change` is true for every batch
one sees. Somebody else's batch, job or job file answers `404` exactly like one that does not exist. A work's page and
the Reader say whether a chapter is on its way or here, whoever asked. A file is fetched once; whoever asks for it
later gets the work on their shelf at once.
In `/api/downloads/settings`, `auto_download` is each person's own; the other fields are the household's and for
managers. Place, marks, quotes and reader settings are each person's own.

| Route | Purpose |
|---|---|
| `POST /api/downloads` · `GET /api/downloads[/{batch}]` | Queue a batch, watch batches and jobs. In the list each batch says what went wrong in it: `problems` counts its failed chapters by category (`{"transport": 2}`, `{}` when none did). |
| `POST /api/downloads/{batch}/{pause,resume,retry-failed,cancel}` · `/reorder` · `POST /api/downloads/jobs/{job}/{retry,cancel}` | Control durable jobs. |
| `DELETE /api/downloads/history` | Clear history only; content and progress are untouched. |
| `GET /api/reader/units/{id}/pages` · `/pages/{index}` | Page list and page bytes, served with `Content-Security-Policy: sandbox` and `nosniff`. The list is `no-store`; a page is `private` with an `ETag`, reused for an hour and after that shown while it is checked (`If-None-Match` answers `304`). |
| `POST /api/reader/units/{id}/read-ahead` | `{page?, limit?, next_pages?}`: have the pages from `page` on (default: where reading would resume) ready in the Reader Cache. First the next page, then the next unit's page list and the page it will open at, then a few more of both, then the rest of this unit and on into the units after it. `next_pages` (0 to 3, default 2) is how many pages of the next unit come early; 0 leaves it until this unit is done. In the background, with one of the places the source declares for its images left free where it has several, never more than `reader.preload_next` pages; answers `202` at once. Asking again from another page or unit replaces what is still queued. |
| `POST /api/reader/units/{id}/progress` · `/mark-read` · `/mark-unread` · `/engagement` · `POST /api/reader/works/{id}/leave` | Progress with a monotonic revision (stale tabs cannot rewind it), explicit read state, engagement for auto-download, and leaving a work. |

## Shelf, follow and attention (§20–23, §30, §44)

All of this is each person's own. An id of something that is somebody else's answers exactly like an id that does not
exist. Deleting files is for managers, also as `delete_files` of a shelf route; `removal-summary` tells them in
`others_with_it` how many other people have the work, never who. It is `null` for everybody else, and while no file is
downloaded.

| Route | Purpose |
|---|---|
| `GET /api/shelf` | Views (all, saved, reading, completed, favourites), local-only search. |
| `POST /api/shelf/{work}` · `GET /api/shelf/{work}/removal-summary` · `DELETE /api/shelf/{work}` · `DELETE /api/works/{work}/files` | Save, see exactly what removal would do, remove, delete files — each independent. |
| `GET /api/follows` · `POST /api/follows/{work}` · `/check` · `/preferred-source` · `POST /api/follows/check-all` · `POST /api/follows/undo` · `DELETE /api/follows/{work}` | Follow with baselines, manual checks, preferred source changes, immediate unfollow with undo. |
| `GET /api/notifications[?attention=true]` · `POST /api/notifications/{mark-all-seen,clear-seen,cleanup}` | In-app notifications and Needs Attention. Seen state never changes reading state. |

## Storage, import, backup, restore, export (§24–25, §33–34, §37–38)

| Route | Purpose |
|---|---|
| `GET /api/storage/browse[?path=…]` | The folders in a folder of this computer, for choosing one: `{parent, current, entries: [{name, path}]}`. Without `path`, where to begin: `parent` is null and each entry has a `kind`, `storage` (files are kept there already), `disk` (connected or given to the container), `home` or `all` (`/`). On Windows these are the drives, without `kind`. |
| `GET /api/storage` · `POST /api/storage/roots` · `/{root}/default` · `/{root}/remap` · `/{root}/migrate` · `POST /api/storage/migrations/{id}/discard-old-copy` · `POST /api/storage/scan` | Locations with space and reserve, resumable migration, mount remap, reconciliation. Old storage is never deleted automatically. `422 ROOT_REJECTED` adds `category`: `folder_missing`, `folder_overlaps` (inside or around a location there is), `folder_used` (holds another library) or `folder_closed` (no writing there). |
| `POST /api/import/uploads?filename=` · `POST /api/import` | Review an upload (format, pages, association suggestions), then import by Copy or Move. |
| `GET|POST /api/backups` · `POST /api/backups/verify` | Library and Full backups, retention, due state, same-disk warning. The list gives the file name only, and `folder`, where the copies are made: null in a container, whose path for it is not the one on the computer. Verifying and restoring take `{backup_id}`, the `id` from the list, or `{path}`, the full path of an archive that is in no list (one brought from another machine): `404 BACKUP_NOT_FOUND`, `422 BACKUP_FILE_GONE` when the recorded file is not there, `422 BACKUP_PATH_INCOMPLETE` for a name without its folder. |
| `POST /api/restore/preflight` · `POST /api/restore` | Compatibility, plugins and permissions first; then Merge or Replace with a Safety Snapshot. The answer's `accounts` says what passwords that do not travel leave to do: `locked` (`[{id, name}]`: every account the restore added, closed until a manager sets a password, also if it had none; empty for a person alone), `manager_password_required` (a manager is open next to other accounts and has to set one first) and `message` (the same in words, or `null`). |
| `POST /api/export/preview` · `POST /api/export` · `GET /api/export/{job}` · `POST /api/export/{job}/retry-failed` · `DELETE /api/export/history` | A resumable one-way copy of one or several works; history cleanup never deletes exported files. `422 EXPORT_REFUSED` adds `category` when it is about the folder: `destination_missing`, `destination_closed` (no writing there) or `destination_full`. |

## Remote access and first run (§28–29)

| Route | Purpose |
|---|---|
| `GET /api/auth/state` | For managers: passkeys, sessions, recovery state, trusted networks, the single-gateway warning, and `home_networks`: the private networks this computer and its router are in. They are proposed, not trusted; empty where the computer does not say. Everybody else, signed in or not, gets `{canonical_hostname, remote_enabled, access, session_lifetimes}`. |
| `POST /api/auth/hostname` · `POST /api/auth/networks` | The canonical HTTPS hostname and the trusted network configuration. |
| `POST /api/auth/passkeys/register/options` · `/register` · `DELETE /api/auth/passkeys/{id}` | Registration needs LAN, a Recovery Code or an existing session. The first passkey returns the Recovery Code once. |
| `POST /api/auth/sign-in/options` · `/sign-in` · `/sign-out` | The passkey ceremony; the session token only ever travels in an HttpOnly cookie. Signing out also leaves the account this browser was in. |
| `GET /api/auth/sessions` · `DELETE /api/auth/sessions/{id}` · `POST /api/auth/sessions/revoke-others` | Session list with labels and activity, revoke one or all others. |
| `POST /api/auth/recovery/regenerate` · `POST /api/auth/lan-recovery` | A new code invalidates the old one; LAN Recovery clears remote auth only and says so. |
| `GET /api/first-run` · `POST /api/first-run/{storage,access-mode,finish}` | The short setup flow. Nothing else is gated on it. `network` is as in `GET /api/auth/state`, `home_networks` included. |

## Adapter generator (§12)

| Route | Purpose |
|---|---|
| `POST /api/generator/drafts` · `GET /api/generator/drafts[/{id}]` | Discover a site from a URL; the preview carries recipes, per-capability confidence, the permissions an install would ask for, the domains rejected as ads or analytics, and every fetch discovery made. A site that cannot be read is `422 DISCOVERY_FAILED` with `category` `transport` (no answer), `not_allowed` (the egress policy refuses it), `not_an_address` or `unreadable` (endless redirects, too large); the answer never names the address or where it leads. |
| `POST /api/generator/drafts/{id}/test` | Run the draft's packaged tests offline against the captured pages. |
| `POST /api/generator/drafts/{id}/generate` · `/install` | Generate writes a validated `.osp` and reports `installed: false`; installing is a separate call with its own permission approval. |
| `POST /api/generator/drafts/{id}/submission` | Write a submission bundle to disk. Nothing is published. |
| `POST /api/generator/repair/{plugin_id}/diagnose` · `/repair/{plugin_id}` · `/repair/{plugin_id}/activate` | Diagnose the installed adapter, produce a validated new version with a selector diff, then activate it explicitly. A site that cannot be read answers as for a draft. |
| `POST /api/generator/test-source/markup` | Development only: switch the bundled Test Source's markup to exercise repair. 404 unless the Test Source is enabled. |

## Events

`GET /api/events` emits named events with JSON payloads. What is personal (shelf, progress, follows, one's own
notices) reaches only the browsers of that account; what is the household's (downloads, sources, tasks, a corrected
work) reaches everyone. All tabs of one account see the same, so they stay consistent: download and job progress, catalogue refresh outcomes, shelf and follow changes, notification
create and resolve, source health transitions, and import, backup and export activity.
