-- Migration 0015: passkeys (decision 0019).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- What a passkey knows its account by: random bytes, base64url, made with the first passkey.
-- Not the id of the account, because an import can make ids out of names.
ALTER TABLE users ADD COLUMN passkey_handle TEXT;

CREATE UNIQUE INDEX users_passkey_handle ON users (passkey_handle);

-- When the account answered the offer of a passkey after a sign-in with a link: it said no, or it
-- added a passkey, there or on the account page. Until then it is null, and the offer comes back.
ALTER TABLE users ADD COLUMN passkey_offer_answered_at TEXT;

-- One row per passkey. It holds the public key only, so a copy of the database cannot be used
-- to sign in.
CREATE TABLE credentials (
  -- Our own random id, for links, forms and the audit log.
  id TEXT PRIMARY KEY,
  -- The id that the authenticator chose, base64url. It belongs to one account only.
  credential_id TEXT NOT NULL UNIQUE CHECK (length(credential_id) > 0),
  user_id TEXT NOT NULL REFERENCES users (id),
  -- COSE, as the authenticator sent it.
  public_key BLOB NOT NULL,
  -- The signature counter of the last sign-in. Passkeys that sync always send 0.
  sign_count INTEGER NOT NULL CHECK (sign_count >= 0),
  -- How a browser reaches the authenticator, as a JSON array.
  transports TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(transports) AND json_type(transports) = 'array'
  ),
  -- The host name that the passkey was made for. It works at no other one.
  rp_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) > 0),
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE INDEX credentials_user ON credentials (user_id, created_at);

-- A suspension can come between the challenge and the answer. An account with no email address
-- could not be recovered, and the system account has none.
CREATE TRIGGER credentials_need_an_account BEFORE INSERT ON credentials
WHEN NOT EXISTS (
  SELECT 1 FROM users
  WHERE id = NEW.user_id AND status = 'active' AND trim(COALESCE(email, '')) <> ''
)
BEGIN
  SELECT RAISE(ABORT, 'a passkey needs an active account with an email address');
END;

-- Only the name, the counter and the last use change.
CREATE TRIGGER credentials_stay_with_their_account
BEFORE UPDATE OF id, credential_id, user_id, public_key, rp_id ON credentials
BEGIN
  SELECT RAISE(ABORT, 'a passkey never changes its key or its account');
END;

-- The challenges that wait for an answer. An answer deletes its row, so it works once.
CREATE TABLE passkey_challenges (
  challenge TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('sign-in', 'add')),
  -- SHA-256 of what only the browser that asked has: the session id to add a passkey, and the
  -- token of a short-lived cookie to sign in.
  browser_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL
) WITHOUT ROWID;

CREATE INDEX passkey_challenges_expiry ON passkey_challenges (expires_at);
