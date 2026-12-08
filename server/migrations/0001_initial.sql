CREATE TABLE account (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    avatar_url TEXT,
    device_name TEXT NOT NULL,
    settings TEXT NOT NULL CHECK (json_valid(settings))
);

CREATE TABLE sessions (
    token_hash BLOB PRIMARY KEY NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_expiry ON sessions (expires_at);

CREATE TABLE apps (
    id TEXT PRIMARY KEY NOT NULL,
    sort_order INTEGER NOT NULL,
    body TEXT NOT NULL CHECK (json_valid(body))
);
CREATE INDEX apps_order ON apps (sort_order, id);

CREATE TABLE wallpapers (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    file TEXT NOT NULL,
    accent TEXT NOT NULL
);

CREATE TABLE trash (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    original_path TEXT NOT NULL,
    kind TEXT NOT NULL,
    size INTEGER NOT NULL,
    deleted_at TEXT NOT NULL
);

CREATE TABLE recents (
    path TEXT PRIMARY KEY NOT NULL,
    accessed_at TEXT NOT NULL
);
CREATE INDEX recents_access ON recents (accessed_at DESC);

CREATE TABLE favorites (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    paths TEXT NOT NULL CHECK (json_valid(paths))
);

CREATE TABLE shares (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    host TEXT NOT NULL,
    share TEXT NOT NULL,
    username TEXT
);
