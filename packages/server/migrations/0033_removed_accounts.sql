-- Migration 0033: admins remove accounts (decision 0040).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- When an admin removed the account, or null. The row stays, because everything that the person wrote
-- points to it. The removal takes out the name and the address and leaves the account suspended, so the
-- triggers for suspended accounts refuse a session (migration 0013) and a passkey (migration 0015).
ALTER TABLE users ADD COLUMN removed_at TEXT;

-- No update brings a removed account back. `version` and `edits_before_new` aren't in the list, because
-- triggers write them right after the removal (migration 0013).
CREATE TRIGGER users_removed_stays
BEFORE UPDATE OF id, display_name, email, trust_level, status, signup_region, passkey_handle,
  passkey_offer_answered_at, removed_at ON users
WHEN OLD.removed_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'a removed account never changes');
END;
