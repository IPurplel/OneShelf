-- Signing in to an account (ADR 0006): which browsers are signed in, and how each password is checked.
-- Neither table ever travels in a backup: a restored account with a password stays locked until someone sets one.
CREATE TABLE profile_sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,               -- SHA-256 of the cookie; the cookie itself is never stored
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    remembered INTEGER NOT NULL CHECK (remembered IN (0, 1)),
    created_at TEXT NOT NULL,
    last_active_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE INDEX profile_sessions_by_profile ON profile_sessions(profile_id, created_at);

CREATE TABLE profile_secrets (
    profile_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
    phc TEXT NOT NULL,                             -- Argon2id, with its own salt and parameters
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT,
    updated_at TEXT NOT NULL
);
