-- Logins and roles
-- role: 'procurement' = full access, 'foreman' = add tools only. Not signed in = read only.
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT,
  role          TEXT    NOT NULL DEFAULT 'foreman',
  sites         TEXT,                       -- JSON array of locations a foreman may add to; NULL = any
  password_hash TEXT    NOT NULL,           -- pbkdf2$<iterations>$<salt b64>$<hash b64>
  must_change   INTEGER NOT NULL DEFAULT 1, -- ask for a new password at next sign-in
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_login    TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,              -- SHA-256 of the cookie value
  user_id    INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS login_failures (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT,
  ip       TEXT,
  at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_login_failures ON login_failures(username, at);
