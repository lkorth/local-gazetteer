-- Migration 0003: suspending an account signs it out everywhere.
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- Accounts are suspended by hand with SQL, or by a future admin page. This trigger works
-- either way: it deletes every session of the account, so no browser stays signed in.
CREATE TRIGGER users_suspension_ends_sessions
AFTER UPDATE OF status ON users
WHEN NEW.status = 'suspended' AND OLD.status <> 'suspended'
BEGIN
  DELETE FROM sessions WHERE user_id = NEW.id;
END;
