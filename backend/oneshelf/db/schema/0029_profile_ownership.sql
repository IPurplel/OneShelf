-- Whose a row is (ADR 0006). Everything a person made of the library gets an owner, and what exists belongs to the
-- first account. profile_id is NOT NULL and has no default: a statement that forgets it must fail, not give the
-- row to somebody. Each table is rebuilt because its key changes; the rows are copied as they are.
-- Where the key no longer starts with the Work or the chapter, an index of its own keeps that lookup (and the
-- foreign key behind it) from reading the whole table.

CREATE TABLE shelf_entries_new (
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    work_id TEXT NOT NULL REFERENCES works(id),
    added_at TEXT NOT NULL,
    is_favorite INTEGER NOT NULL DEFAULT 0 CHECK (is_favorite IN (0, 1)),
    is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0, 1)),
    completed_at TEXT,
    PRIMARY KEY (profile_id, work_id)
);
INSERT INTO shelf_entries_new (profile_id, work_id, added_at, is_favorite, is_pinned, completed_at)
SELECT 'first', work_id, added_at, is_favorite, is_pinned, completed_at FROM shelf_entries;
DROP TABLE shelf_entries;
ALTER TABLE shelf_entries_new RENAME TO shelf_entries;
CREATE INDEX idx_shelf_entries_work ON shelf_entries (work_id);

CREATE TABLE reading_state_new (
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    reading_unit_id TEXT NOT NULL REFERENCES reading_units(id),
    read_state TEXT NOT NULL DEFAULT 'unread' CHECK (read_state IN ('unread', 'partial', 'read')),
    locator_json TEXT,
    fraction REAL CHECK (fraction IS NULL OR (fraction >= 0 AND fraction <= 1)),
    revision INTEGER NOT NULL DEFAULT 0,     -- optimistic progress revision (§25.9)
    updated_at TEXT NOT NULL,
    PRIMARY KEY (profile_id, reading_unit_id)
);
INSERT INTO reading_state_new (profile_id, reading_unit_id, read_state, locator_json, fraction, revision, updated_at)
SELECT 'first', reading_unit_id, read_state, locator_json, fraction, revision, updated_at FROM reading_state;
DROP TABLE reading_state;
ALTER TABLE reading_state_new RENAME TO reading_state;
CREATE INDEX idx_reading_state_unit ON reading_state (reading_unit_id);

CREATE TABLE reading_bookmarks_new (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    reading_unit_id TEXT NOT NULL REFERENCES reading_units(id) ON DELETE CASCADE,
    locator_json TEXT NOT NULL,
    locator_key TEXT NOT NULL,          -- normalized position, so the same place is never marked twice
    label TEXT,
    created_at TEXT NOT NULL,
    operation_id TEXT,
    UNIQUE (profile_id, reading_unit_id, locator_key)
);
INSERT INTO reading_bookmarks_new (id, profile_id, reading_unit_id, locator_json, locator_key, label, created_at,
    operation_id)
SELECT id, 'first', reading_unit_id, locator_json, locator_key, label, created_at, operation_id FROM reading_bookmarks;
DROP TABLE reading_bookmarks;
ALTER TABLE reading_bookmarks_new RENAME TO reading_bookmarks;
CREATE INDEX idx_reading_bookmarks_unit ON reading_bookmarks (reading_unit_id, created_at);
CREATE UNIQUE INDEX idx_reading_bookmarks_operation ON reading_bookmarks (profile_id, operation_id)
    WHERE operation_id IS NOT NULL;

CREATE TABLE reading_highlights_new (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    reading_unit_id TEXT NOT NULL REFERENCES reading_units(id) ON DELETE CASCADE,
    locator_json TEXT NOT NULL,
    text TEXT NOT NULL,
    colour TEXT NOT NULL DEFAULT 'yellow',
    created_at TEXT NOT NULL,
    operation_id TEXT
);
INSERT INTO reading_highlights_new (id, profile_id, reading_unit_id, locator_json, text, colour, created_at,
    operation_id)
SELECT id, 'first', reading_unit_id, locator_json, text, colour, created_at, operation_id FROM reading_highlights;
DROP TABLE reading_highlights;
ALTER TABLE reading_highlights_new RENAME TO reading_highlights;
CREATE INDEX idx_reading_highlights_unit ON reading_highlights (reading_unit_id, created_at);
CREATE INDEX idx_reading_highlights_profile ON reading_highlights (profile_id, created_at);
CREATE UNIQUE INDEX idx_reading_highlights_operation ON reading_highlights (profile_id, operation_id)
    WHERE operation_id IS NOT NULL;

CREATE TABLE reading_activity_new (
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    hour TEXT NOT NULL,
    PRIMARY KEY (profile_id, hour)
);
INSERT INTO reading_activity_new (profile_id, hour) SELECT 'first', hour FROM reading_activity;
DROP TABLE reading_activity;
ALTER TABLE reading_activity_new RENAME TO reading_activity;

CREATE TABLE work_notes_new (
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
    rating INTEGER CHECK (rating IS NULL OR (rating >= 1 AND rating <= 10)),
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (profile_id, work_id)
);
INSERT INTO work_notes_new (profile_id, work_id, rating, note, created_at, updated_at)
SELECT 'first', work_id, rating, note, created_at, updated_at FROM work_notes;
DROP TABLE work_notes;
ALTER TABLE work_notes_new RENAME TO work_notes;
CREATE INDEX idx_work_notes_work ON work_notes (work_id);

CREATE TABLE tags_new (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    color TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (profile_id, name)
);
INSERT INTO tags_new (id, profile_id, name, color, created_at) SELECT id, 'first', name, color, created_at FROM tags;
DROP TABLE tags;
ALTER TABLE tags_new RENAME TO tags;

CREATE TABLE collections_new (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    is_smart INTEGER NOT NULL DEFAULT 0 CHECK (is_smart IN (0, 1)),
    filter_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
INSERT INTO collections_new (id, profile_id, name, is_smart, filter_json, created_at, updated_at)
SELECT id, 'first', name, is_smart, filter_json, created_at, updated_at FROM collections;
DROP TABLE collections;
ALTER TABLE collections_new RENAME TO collections;
CREATE INDEX idx_collections_profile ON collections (profile_id, name);

CREATE TABLE follows_new (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    work_id TEXT NOT NULL REFERENCES works(id),
    language TEXT NOT NULL,
    preferred_source_id TEXT NOT NULL,
    track_id TEXT NOT NULL REFERENCES source_tracks(id),
    last_attempted_at TEXT,
    last_successful_at TEXT,
    created_at TEXT NOT NULL,
    next_check_at TEXT,
    last_error_category TEXT,
    auto_download INTEGER NOT NULL DEFAULT 0 CHECK (auto_download IN (0, 1)),
    UNIQUE (profile_id, work_id, language)
);
INSERT INTO follows_new (id, profile_id, work_id, language, preferred_source_id, track_id, last_attempted_at,
    last_successful_at, created_at, next_check_at, last_error_category, auto_download)
SELECT id, 'first', work_id, language, preferred_source_id, track_id, last_attempted_at, last_successful_at, created_at,
    next_check_at, last_error_category, auto_download FROM follows;
DROP TABLE follows;
ALTER TABLE follows_new RENAME TO follows;
CREATE INDEX idx_follows_work ON follows (work_id);
CREATE INDEX idx_follows_track ON follows (track_id);      -- a track is checked once, then for each who follows it

-- A notice is the household's (NULL: a full disk, a source to sign in to again) or one person's (what came out of a
-- Work they follow, a download they asked for). Whether it was seen is always personal, so it is kept beside it.
CREATE TABLE notifications_new (
    id TEXT PRIMARY KEY,
    profile_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
    dedupe_key TEXT NOT NULL,
    class TEXT NOT NULL CHECK (class IN ('important', 'informational')),
    state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'resolved', 'expired')),
    count INTEGER NOT NULL DEFAULT 1,
    payload_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    resolved_at TEXT
);
INSERT INTO notifications_new (id, profile_id, dedupe_key, class, state, count, payload_json, created_at, updated_at,
    resolved_at)
SELECT id,
    CASE WHEN dedupe_key LIKE 'new-release:%' OR dedupe_key LIKE 'download-failed:%'
           OR dedupe_key LIKE 'catalog-suspicious:%' OR dedupe_key LIKE 'source-recovered:%' THEN 'first' END,
    dedupe_key, class, state, count, payload_json, created_at, updated_at, resolved_at FROM notifications;

CREATE TABLE notification_seen (
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
    seen_at TEXT NOT NULL,
    cleared_at TEXT,                    -- cleared from this person's list; the household's notice stays for the others
    PRIMARY KEY (profile_id, notification_id)
);
INSERT INTO notification_seen (profile_id, notification_id, seen_at)
SELECT 'first', id, updated_at FROM notifications WHERE seen = 1;
DROP TABLE notifications;
ALTER TABLE notifications_new RENAME TO notifications;
-- NULLs are all different to a UNIQUE constraint, so "one notice per problem" needs one index for each kind.
CREATE UNIQUE INDEX idx_notifications_personal ON notifications (profile_id, dedupe_key) WHERE profile_id IS NOT NULL;
CREATE UNIQUE INDEX idx_notifications_household ON notifications (dedupe_key) WHERE profile_id IS NULL;
CREATE INDEX idx_notification_seen_notification ON notification_seen (notification_id);

-- What one person prefers. How the household's OneShelf works stays in `settings`.
CREATE TABLE profile_settings (
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (profile_id, key)
);
INSERT INTO profile_settings (profile_id, key, value_json, updated_at)
SELECT 'first', key, value_json, updated_at FROM settings
WHERE scope = 'global' AND scope_id = ''
  AND (key = 'goals.books_per_year' OR key = 'notifications.source_recovered' OR substr(key, 1, 7) = 'reader.');
DELETE FROM settings
WHERE scope = 'global' AND scope_id = ''
  AND (key = 'goals.books_per_year' OR key = 'notifications.source_recovered' OR substr(key, 1, 7) = 'reader.');

-- Who asked for a download: whose shelf receives the Work, and who may cancel it. NULL once that account is gone.
ALTER TABLE download_batches ADD COLUMN profile_id TEXT REFERENCES profiles(id) ON DELETE SET NULL;
UPDATE download_batches SET profile_id = 'first';
