DROP TABLE sessions;

CREATE TABLE sessions (
    token_hash BLOB PRIMARY KEY NOT NULL,
    expires_at INTEGER NOT NULL,
    key_hash BLOB NOT NULL
);
CREATE INDEX sessions_expiry ON sessions (expires_at);
