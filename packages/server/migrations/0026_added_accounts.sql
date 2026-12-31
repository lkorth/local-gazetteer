-- Migration 0026: admins add accounts (decision 0030).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- The email addresses that an admin added and that have no account yet. The row goes away when the
-- person makes the account or when an admin removes the address. The audit log keeps who added whom.
CREATE TABLE added_accounts (
  -- Random. The forms name the entry with it, so no address gets into a URL.
  id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 32),
  -- Compared as in `users`.
  email TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (trim(email) <> ''),
  -- The role of the account when it is made. Nothing reads it after that.
  trust_level TEXT NOT NULL CHECK (trust_level IN ('new', 'trusted')),
  added_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  -- What became of the email. 'sending' stays if the server stopped before it knew.
  email_status TEXT NOT NULL DEFAULT 'sending'
    CHECK (email_status IN ('sending', 'sent', 'failed')),
  -- Rises with each try to send the email.
  attempt INTEGER NOT NULL DEFAULT 1
);

-- An address has an account or an entry here, never both. D1 runs one write at a time, so this also
-- holds if someone signs in while an admin adds them.
CREATE TRIGGER added_accounts_have_no_account BEFORE INSERT ON added_accounts
WHEN EXISTS (SELECT 1 FROM users WHERE email = NEW.email)
BEGIN
  SELECT RAISE(ABORT, 'this address has an account');
END;

-- Nothing changes these. An admin removes the entry and adds the address again.
CREATE TRIGGER added_accounts_keep_identity
BEFORE UPDATE OF id, email, trust_level, added_by, created_at ON added_accounts
BEGIN
  SELECT RAISE(ABORT, 'an added account keeps its address, role and admin');
END;

CREATE TRIGGER added_accounts_end_insert AFTER INSERT ON users
WHEN NEW.email IS NOT NULL
BEGIN
  DELETE FROM added_accounts WHERE email = NEW.email;
END;

CREATE TRIGGER added_accounts_end_update AFTER UPDATE OF email ON users
WHEN NEW.email IS NOT NULL
BEGIN
  DELETE FROM added_accounts WHERE email = NEW.email;
END;
