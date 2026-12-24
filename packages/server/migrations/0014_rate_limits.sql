-- Migration 0014: counters for the hourly rate limits (decision 0017).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- One row per key and period. The key is `edit:` and an account id, or `sign-in:` and a keyed
-- hash of the client's address. Never the address itself. The key of the hash is not in this
-- database. Each request that counts also deletes some rows whose period is over.
CREATE TABLE rate_limits (
  key TEXT NOT NULL,
  -- The end of the period.
  expires_at TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (key, expires_at)
) WITHOUT ROWID;

CREATE INDEX rate_limits_expiry ON rate_limits (expires_at);
