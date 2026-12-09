-- Read-only key for direct file URLs. Filled on the next authenticated request of old sessions.
ALTER TABLE sessions ADD COLUMN media_hash BLOB;
