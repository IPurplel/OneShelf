"""Whose every table is, and who every route is for (ADR 0006).

Two lists that have to be complete. A new table or a new route that is not written down here fails the test suite,
so nobody can add a personal row, or a way to it, without saying whose it is. The boundary also reads the route
list while OneShelf runs: a route without an entry is closed.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

# -- tables ----------------------------------------------------------------------------------------------------

TableKind = Literal["personal", "mixed", "through", "shared", "access"]


@dataclass(frozen=True)
class TableOwner:
    """`personal`: profile_id says whose. `mixed`: NULL is the household's. `through`: whoever owns the row of
    `parent` that `column` names. `shared`: the library itself. `access`: who may come in, never what they read."""
    kind: TableKind
    parent: str | None = None
    column: str | None = None


_PERSONAL = TableOwner("personal")
_MIXED = TableOwner("mixed")
_SHARED = TableOwner("shared")
_ACCESS = TableOwner("access")

TABLE_OWNERSHIP: dict[str, TableOwner] = {
    **dict.fromkeys(("shelf_entries", "reading_state", "reading_bookmarks", "reading_highlights", "reading_activity",
                     "work_notes", "tags", "collections", "follows", "profile_settings", "notification_seen"), _PERSONAL),
    "notifications": _MIXED,                 # NULL: a problem of the whole house, such as a full disk
    "download_batches": _MIXED,              # who asked, and only they and the managers see it; NULL once that account is gone
    "work_tags": TableOwner("through", "tags", "tag_id"),
    "collection_works": TableOwner("through", "collections", "collection_id"),
    "follow_baselines": TableOwner("through", "follows", "follow_id"),
    "follow_baseline_units": TableOwner("through", "follow_baselines", "baseline_id"),
    "release_events": TableOwner("through", "follows", "follow_id"),
    **dict.fromkeys(("storage_roots", "works", "work_aliases", "source_listings", "source_tracks", "reading_units",
                     "assets", "work_mappings", "user_overrides", "catalog_snapshots", "snapshot_units", "search_index",
                     "imports", "download_jobs", "download_history", "export_jobs", "export_items", "backup_records",
                     "plugins", "plugin_versions", "bundled_plugins", "generator_drafts", "source_session_refs",
                     "source_health_signals", "source_health_state", "source_check_summary", "storage_migrations",
                     "storage_migration_files", "commit_journal", "app_meta", "first_run", "schema_migrations",
                     "settings", "profiles"), _SHARED),
    **dict.fromkeys(("remote_credentials", "remote_sessions", "remote_recovery", "webauthn_challenges",
                     "profile_sessions", "profile_secrets"), _ACCESS),
}

# -- routes ----------------------------------------------------------------------------------------------------

# personal: only rows of the person asking. mixed: the library as that person sees or changes it. Both handlers
# depend on `require_profile`. shared: the same answer for everybody.
RouteKind = Literal["personal", "mixed", "shared"]
# public: answers before an account is chosen. account: any account. manager: managers only.
RouteAccess = Literal["public", "account", "manager"]


@dataclass(frozen=True)
class RouteRule:
    kind: RouteKind
    access: RouteAccess = "account"


_P = RouteRule("personal")
_M = RouteRule("mixed")
_S = RouteRule("shared")
_MANAGER = RouteRule("shared", "manager")
_PUBLIC = RouteRule("shared", "public")

# Where only a part of a route is for managers (deleting files while removing from the shelf, the household's own
# download settings, a download somebody else asked for), the handler asks `is_manager` itself.
ROUTES: dict[tuple[str, str], RouteRule] = {
    # The program itself
    ("GET", "/api/health"): _PUBLIC,
    ("GET", "/api/ready"): _PUBLIC,
    ("GET", "/api/events"): _M,
    ("GET", "/api/tasks/{task_id}"): _MANAGER,           # backups, restores, exports, scans and moves
    # Accounts
    ("GET", "/api/profiles"): _PUBLIC,
    ("POST", "/api/profiles"): _PUBLIC,
    ("POST", "/api/profiles/setup"): _PUBLIC,
    ("POST", "/api/profiles/{profile_id}/select"): _PUBLIC,
    ("POST", "/api/profiles/sign-out"): _P,
    ("PATCH", "/api/profiles/{profile_id}"): _P,         # one's own, or any for a manager: the handler decides
    ("PUT", "/api/profiles/{profile_id}/password"): _P,
    ("DELETE", "/api/profiles/{profile_id}/password"): _P,
    ("GET", "/api/profiles/{profile_id}/deletion-summary"): _P,
    ("DELETE", "/api/profiles/{profile_id}"): _P,
    ("GET", "/api/profiles/sessions"): _P,
    ("DELETE", "/api/profiles/sessions/{session_id}"): _P,
    ("GET", "/api/profiles/settings"): _MANAGER,
    ("PUT", "/api/profiles/settings"): _MANAGER,
    # Access from outside
    ("GET", "/api/auth/state"): _PUBLIC,
    ("POST", "/api/auth/sign-in/options"): _PUBLIC,
    ("POST", "/api/auth/sign-in"): _PUBLIC,
    ("POST", "/api/auth/sign-out"): _PUBLIC,
    ("POST", "/api/auth/lan-recovery"): _PUBLIC,
    ("POST", "/api/auth/hostname"): _MANAGER,
    ("POST", "/api/auth/networks"): _MANAGER,
    ("POST", "/api/auth/passkeys/register/options"): _MANAGER,
    ("POST", "/api/auth/passkeys/register"): _MANAGER,
    ("DELETE", "/api/auth/passkeys/{credential_id}"): _MANAGER,
    ("POST", "/api/auth/recovery/regenerate"): _MANAGER,
    ("GET", "/api/auth/sessions"): _MANAGER,
    ("DELETE", "/api/auth/sessions/{session_id}"): _MANAGER,
    ("POST", "/api/auth/sessions/revoke-others"): _MANAGER,
    ("GET", "/api/first-run"): _MANAGER,
    ("POST", "/api/first-run/storage"): _MANAGER,
    ("POST", "/api/first-run/access-mode"): _MANAGER,
    ("POST", "/api/first-run/finish"): _MANAGER,
    # Home, finding something to read
    ("GET", "/api/home"): _P,
    ("GET", "/api/search"): _M,
    ("POST", "/api/search/retry"): _M,
    ("GET", "/api/discover/sources"): _S,
    ("GET", "/api/discover/list"): _M,
    ("GET", "/api/discover/random"): _M,
    ("POST", "/api/resolve-url"): _M,
    ("POST", "/api/listings/bind"): _M,
    ("POST", "/api/listings/open"): _M,
    ("POST", "/api/listings/download"): _M,
    ("GET", "/api/covers"): _S,
    ("POST", "/api/covers/kept"): _S,
    # A work and its chapters
    ("GET", "/api/works/{work_id}"): _M,
    ("PATCH", "/api/works/{work_id}"): _M,
    ("PATCH", "/api/reading-units/{unit_id}"): _M,
    ("GET", "/api/reading-units/{unit_id}/formats"): _S,
    ("GET", "/api/tracks/{track_id}/catalog"): _S,
    ("POST", "/api/tracks/{track_id}/catalog/refresh"): _S,
    ("POST", "/api/tracks/{track_id}/catalog/trust"): _S,
    ("GET", "/api/tracks/{track_id}/languages"): _S,
    # These move chapters, and with them everybody's reading position, from one work to another, or take a source away.
    ("POST", "/api/mappings/merge"): _MANAGER,
    ("POST", "/api/mappings/split"): _MANAGER,
    ("POST", "/api/mappings/unlink"): _MANAGER,
    ("POST", "/api/mappings/never-match"): _MANAGER,
    ("GET", "/api/maintenance/reclassification"): _MANAGER,
    ("POST", "/api/maintenance/reclassification"): _MANAGER,
    # The shelf and what a person keeps with it
    ("GET", "/api/shelf"): _P,
    ("POST", "/api/shelf/batch"): _P,
    ("POST", "/api/shelf/{work_id}"): _P,
    ("DELETE", "/api/shelf/{work_id}"): _P,
    ("GET", "/api/shelf/{work_id}/removal-summary"): _P,
    ("GET", "/api/follows"): _P,
    ("POST", "/api/follows/undo"): _P,
    ("POST", "/api/follows/check-all"): _P,
    ("POST", "/api/follows/{work_id}"): _P,
    ("DELETE", "/api/follows/{work_id}"): _P,
    ("POST", "/api/follows/{work_id}/preferred-source"): _P,
    ("POST", "/api/follows/{work_id}/auto-download"): _P,
    ("POST", "/api/follows/{work_id}/seen"): _P,
    ("POST", "/api/follows/{work_id}/check"): _P,
    ("GET", "/api/tags"): _P,
    ("POST", "/api/tags"): _P,
    ("DELETE", "/api/tags/{tag_id}"): _P,
    ("GET", "/api/works/{work_id}/tags"): _P,
    ("POST", "/api/works/{work_id}/tags/{tag_id}"): _P,
    ("DELETE", "/api/works/{work_id}/tags/{tag_id}"): _P,
    ("GET", "/api/collections"): _P,
    ("POST", "/api/collections"): _P,
    ("GET", "/api/collections/{collection_id}"): _P,
    ("PATCH", "/api/collections/{collection_id}"): _P,
    ("DELETE", "/api/collections/{collection_id}"): _P,
    ("GET", "/api/collections/{collection_id}/works"): _P,
    ("POST", "/api/collections/{collection_id}/works/{work_id}"): _P,
    ("DELETE", "/api/collections/{collection_id}/works/{work_id}"): _P,
    ("GET", "/api/works/{work_id}/collections"): _P,
    ("GET", "/api/works/{work_id}/notes"): _P,
    ("PUT", "/api/works/{work_id}/notes"): _P,
    ("DELETE", "/api/works/{work_id}/notes"): _P,
    ("GET", "/api/notifications"): _P,
    ("POST", "/api/notifications/{action}"): _P,
    ("GET", "/api/notifications/settings"): _P,
    ("POST", "/api/notifications/settings"): _P,
    ("GET", "/api/history"): _P,
    ("GET", "/api/stats"): _P,
    ("GET", "/api/goals"): _P,
    ("PUT", "/api/goals"): _P,
    ("GET", "/api/highlights"): _P,
    # Reading
    ("GET", "/api/reader/settings"): _P,
    ("POST", "/api/reader/settings"): _P,
    ("GET", "/api/reader/units/{unit_id}/progress"): _P,
    ("POST", "/api/reader/units/{unit_id}/progress"): _P,
    ("POST", "/api/reader/units/{unit_id}/engagement"): _P,
    ("POST", "/api/reader/units/{unit_id}/read-ahead"): _P,
    ("GET", "/api/reader/units/{unit_id}/marks"): _P,
    ("POST", "/api/reader/units/{unit_id}/bookmarks"): _P,
    ("POST", "/api/reader/units/{unit_id}/highlights"): _P,
    ("POST", "/api/reader/units/{unit_id}/{action}"): _P,
    ("DELETE", "/api/reader/bookmarks/{mark_id}"): _P,
    ("DELETE", "/api/reader/highlights/{mark_id}"): _P,
    ("POST", "/api/reader/works/{work_id}/leave"): _P,
    ("GET", "/api/reader/units/{unit_id}/pages"): _S,
    ("GET", "/api/reader/units/{unit_id}/pages/{index}"): _M,     # keeps what is around it cached for who reads
    ("GET", "/api/reader/units/{unit_id}/context"): _S,
    ("GET", "/api/reader/units/{unit_id}/file"): _S,
    ("GET", "/api/reader/units/{unit_id}/text"): _S,
    ("GET", "/api/reader/units/{unit_id}/alternatives"): _S,
    # Downloads and files
    ("GET", "/api/downloads"): _M,
    ("POST", "/api/downloads"): _M,
    ("GET", "/api/downloads/settings"): _M,
    ("POST", "/api/downloads/settings"): _M,
    ("GET", "/api/downloads/{batch_id}"): _M,
    ("POST", "/api/downloads/{batch_id}/reorder"): _M,
    ("POST", "/api/downloads/{batch_id}/{action}"): _M,
    ("POST", "/api/downloads/jobs/{job_id}/{action}"): _M,
    ("GET", "/api/downloads/jobs/{job_id}/file"): _M,
    ("DELETE", "/api/downloads/history"): _MANAGER,
    ("DELETE", "/api/works/{work_id}/files"): _MANAGER,
    ("DELETE", "/api/units/{unit_id}/files"): _MANAGER,
    ("POST", "/api/import/uploads"): _M,                 # suggests a work, those on one's shelf first
    ("POST", "/api/import"): _M,
    # Storage, backups, exports, diagnostics
    ("GET", "/api/storage"): _S,
    ("GET", "/api/storage/browse"): _MANAGER,
    ("POST", "/api/storage/roots"): _MANAGER,
    ("POST", "/api/storage/roots/{root_id}/default"): _MANAGER,
    ("POST", "/api/storage/roots/{root_id}/migrate"): _MANAGER,
    ("POST", "/api/storage/roots/{root_id}/remap"): _MANAGER,
    ("GET", "/api/storage/migrations"): _MANAGER,
    ("GET", "/api/storage/migrations/{migration_id}"): _MANAGER,
    ("POST", "/api/storage/migrations/{migration_id}/resume"): _MANAGER,
    ("POST", "/api/storage/migrations/{migration_id}/discard-old-copy"): _MANAGER,
    ("POST", "/api/storage/scan"): _MANAGER,
    ("GET", "/api/backups"): _MANAGER,
    ("POST", "/api/backups"): _MANAGER,
    ("POST", "/api/backups/verify"): _MANAGER,
    ("POST", "/api/restore"): _MANAGER,
    ("POST", "/api/restore/preflight"): _MANAGER,
    ("POST", "/api/export"): _MANAGER,
    ("POST", "/api/export/preview"): _MANAGER,
    ("GET", "/api/export/{job_id}"): _MANAGER,
    ("POST", "/api/export/{job_id}/retry-failed"): _MANAGER,
    ("DELETE", "/api/export/history"): _MANAGER,
    ("GET", "/api/diagnostics"): _MANAGER,
    ("DELETE", "/api/diagnostics"): _MANAGER,
    ("GET", "/api/diagnostics/recent"): _MANAGER,
    ("GET", "/api/diagnostics/traffic"): _MANAGER,
    # Sources
    ("GET", "/api/sources"): _S,
    ("GET", "/api/sources/{plugin_id}/health"): _S,
    ("GET", "/api/sources/{source_id}/health/state"): _S,
    ("GET", "/api/registry"): _S,
    ("POST", "/api/sources/uploads"): _MANAGER,
    ("POST", "/api/sources/install"): _MANAGER,
    ("DELETE", "/api/sources/{plugin_id}"): _MANAGER,
    ("POST", "/api/sources/{plugin_id}/approve"): _MANAGER,
    ("POST", "/api/sources/{plugin_id}/disable"): _MANAGER,
    ("POST", "/api/sources/{plugin_id}/enable"): _MANAGER,
    ("POST", "/api/sources/{plugin_id}/rollback"): _MANAGER,
    ("POST", "/api/sources/{plugin_id}/login"): _MANAGER,
    ("GET", "/api/sources/{plugin_id}/session"): _MANAGER,
    ("DELETE", "/api/sources/{plugin_id}/session"): _MANAGER,
    ("POST", "/api/sources/{plugin_id}/session/validate"): _MANAGER,
    ("DELETE", "/api/logins/{login_id}"): _MANAGER,
    ("POST", "/api/logins/{login_id}/complete"): _MANAGER,
    ("GET", "/api/logins/{login_id}/frame"): _MANAGER,
    ("POST", "/api/logins/{login_id}/input"): _MANAGER,
    ("POST", "/api/registry/review-package"): _MANAGER,
    ("POST", "/api/registry/install"): _MANAGER,
    ("GET", "/api/generator/drafts"): _MANAGER,
    ("POST", "/api/generator/drafts"): _MANAGER,
    ("GET", "/api/generator/drafts/{draft_id}"): _MANAGER,
    ("POST", "/api/generator/drafts/{draft_id}/generate"): _MANAGER,
    ("POST", "/api/generator/drafts/{draft_id}/install"): _MANAGER,
    ("POST", "/api/generator/drafts/{draft_id}/submission"): _MANAGER,
    ("POST", "/api/generator/drafts/{draft_id}/test"): _MANAGER,
    ("POST", "/api/generator/repair/{plugin_id}"): _MANAGER,
    ("POST", "/api/generator/repair/{plugin_id}/activate"): _MANAGER,
    ("POST", "/api/generator/repair/{plugin_id}/diagnose"): _MANAGER,
    ("POST", "/api/generator/test-source/markup"): _MANAGER,
}


def _index() -> dict[tuple[str, int], list[tuple[tuple[str | None, ...], RouteRule]]]:
    """Templates by method and length, the most literal first: the order the application answers in, where a
    fixed path is always registered before the one with a parameter in its place (tests/unit/test_route_order.py)."""
    index: dict[tuple[str, int], list[tuple[tuple[str | None, ...], RouteRule]]] = {}
    for (method, template), rule in ROUTES.items():
        segments = tuple(None if part.startswith("{") else part for part in template.split("/"))
        index.setdefault((method, len(segments)), []).append((segments, rule))
    for candidates in index.values():
        candidates.sort(key=lambda candidate: [part is None for part in candidate[0]])
    return index


_INDEX = _index()


def rule_for(method: str, path: str) -> RouteRule | None:
    """The rule of the route that answers this request, or None for one nobody has classified: that one is closed."""
    parts = path.split("/")
    for segments, rule in _INDEX.get((method, len(parts)), ()):
        if all(want is None or want == part for want, part in zip(segments, parts, strict=True)):
            return rule
    return None
