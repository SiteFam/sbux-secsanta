-- Partners who can log in. The first user (the organizer, is_admin = 1) is created from the
-- ADMIN_USERNAME / ADMIN_PASSWORD secrets the first time they log in.
CREATE TABLE users (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    username    TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name        TEXT NOT NULL,
    pw_hash     TEXT NOT NULL,                 -- pbkdf2$iterations$salt$hash
    is_admin    INTEGER NOT NULL DEFAULT 0,
    must_change INTEGER NOT NULL DEFAULT 1,    -- temporary password: pick a new one at first login
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Each partner's own wishlist. Only that partner can change it.
CREATE TABLE items (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    link       TEXT NOT NULL DEFAULT '',
    note       TEXT NOT NULL DEFAULT '',
    price      TEXT NOT NULL DEFAULT '',
    position   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX items_user ON items(user_id, position);

-- The draw: giver_id buys for receiver_id. No API ever returns more than the caller's own row.
CREATE TABLE assignments (
    giver_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    receiver_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    CHECK (giver_id <> receiver_id)
);

-- Only a hash of the cookie value is stored, so a database leak does not leak live sessions.
CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Throttles password guessing (per username and per IP address).
CREATE TABLE login_failures (
    key      TEXT PRIMARY KEY,
    count    INTEGER NOT NULL,
    first_at INTEGER NOT NULL
);
