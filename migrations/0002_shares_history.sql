-- 0002_shares_history.sql · 版本历史 & 分享链接

CREATE TABLE IF NOT EXISTS note_versions (
  id         TEXT    PRIMARY KEY,
  note_id    TEXT    NOT NULL,
  title      TEXT    NOT NULL DEFAULT '',
  content    TEXT    NOT NULL DEFAULT '',
  color      TEXT    NOT NULL DEFAULT 'yellow',
  reason     TEXT    NOT NULL DEFAULT 'auto',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_versions_note ON note_versions (note_id, created_at DESC);

CREATE TABLE IF NOT EXISTS shares (
  id            TEXT    PRIMARY KEY,
  token         TEXT    NOT NULL,
  note_id       TEXT    NOT NULL,
  password_salt TEXT,
  password_hash TEXT,
  expires_at    INTEGER,
  revoked       INTEGER NOT NULL DEFAULT 0,
  views         INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  last_viewed_at INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_shares_token ON shares (token);
CREATE INDEX IF NOT EXISTS idx_shares_note ON shares (note_id);
