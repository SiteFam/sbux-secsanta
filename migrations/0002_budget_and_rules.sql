-- Organizer-set values shown to everyone, e.g. the gift budget.
CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- "Don't match these two" rules. Each pair is stored once (a_id < b_id) and works both ways:
-- neither person may be drawn for the other. Only the organizer can see or change these.
CREATE TABLE exclusions (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    a_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    b_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    CHECK (a_id < b_id),
    UNIQUE (a_id, b_id)
);
