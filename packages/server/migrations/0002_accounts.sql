-- Migration 0002: sign-in links, sessions, and a guard on approvals.
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- A signed-in browser. The cookie holds a random id. Only its SHA-256 hash is stored, so a
-- copy of the database cannot be used to sign in.
CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  -- Every form that changes state sends this token back (CSRF protection).
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX sessions_user ON sessions (user_id);

-- Sign-in links sent by email. Only the SHA-256 hash of each token is stored.
-- A token works once (used_at) and only until expires_at.
CREATE TABLE email_tokens (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  purpose TEXT NOT NULL CHECK (purpose IN ('sign-in')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE INDEX email_tokens_email ON email_tokens (email, created_at);

-- Only a revision that waits for review can go live through a status change. A second
-- approval, or an approval that races a rejection, fails here, and its whole batch rolls back.
-- (An UPDATE that matches no rows succeeds, so the WHERE clause alone cannot stop the batch.)
CREATE TRIGGER revisions_publish_only_pending
BEFORE UPDATE OF status ON revisions
WHEN NEW.status = 'published' AND OLD.status <> 'pending'
BEGIN
  SELECT RAISE(ABORT, 'only a pending revision can be published');
END;
