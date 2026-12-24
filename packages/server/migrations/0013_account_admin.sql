-- Migration 0013: admins change roles and suspend accounts (decision 0018).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- Rises with every change of the role or the status, so a form that an admin opened before
-- another change is refused.
ALTER TABLE users ADD COLUMN version INTEGER NOT NULL DEFAULT 0;

-- The published edits that the account had when its level went back to 'new'. They no longer
-- count towards 'trusted', so the account starts over.
ALTER TABLE users ADD COLUMN edits_before_new INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER users_role_version AFTER UPDATE OF trust_level, status ON users
WHEN NEW.trust_level <> OLD.trust_level OR NEW.status <> OLD.status
BEGIN
  UPDATE users SET version = version + 1 WHERE id = NEW.id;
END;

CREATE TRIGGER users_new_starts_over AFTER UPDATE OF trust_level ON users
WHEN NEW.trust_level = 'new' AND OLD.trust_level <> 'new'
BEGIN
  UPDATE users SET edits_before_new = (
    SELECT COUNT(*) FROM revisions WHERE author_id = NEW.id AND status = 'published'
  ) WHERE id = NEW.id;
END;

-- The site always keeps an active admin. D1 runs one write at a time, so this holds even if
-- two admins give up the role at the same moment. An account without an email address does
-- not count, because nobody can sign in to it.
CREATE TRIGGER users_keep_an_admin BEFORE UPDATE OF trust_level, status, email ON users
WHEN OLD.trust_level = 'admin' AND OLD.status = 'active' AND trim(COALESCE(OLD.email, '')) <> ''
  AND (
    NEW.trust_level <> 'admin' OR NEW.status <> 'active' OR trim(COALESCE(NEW.email, '')) = ''
  )
  AND NOT EXISTS (
    SELECT 1 FROM users WHERE id NOT IN (OLD.id, 'system') AND trust_level = 'admin'
      AND status = 'active' AND trim(COALESCE(email, '')) <> ''
  )
BEGIN
  SELECT RAISE(ABORT, 'the last active admin stays');
END;

CREATE TRIGGER users_keep_an_admin_row BEFORE DELETE ON users
WHEN OLD.trust_level = 'admin' AND OLD.status = 'active' AND trim(COALESCE(OLD.email, '')) <> ''
  AND NOT EXISTS (
    SELECT 1 FROM users WHERE id NOT IN (OLD.id, 'system') AND trust_level = 'admin'
      AND status = 'active' AND trim(COALESCE(email, '')) <> ''
  )
BEGIN
  SELECT RAISE(ABORT, 'the last active admin stays');
END;

-- The engine owns pages through this account. It has no email address, so nobody can sign in
-- to it.
CREATE TRIGGER users_system_stays BEFORE UPDATE OF id, trust_level, status, email ON users
WHEN OLD.id = 'system' AND (
  NEW.id <> OLD.id OR NEW.trust_level <> OLD.trust_level OR NEW.status <> OLD.status
  OR NEW.email IS NOT OLD.email
)
BEGIN
  SELECT RAISE(ABORT, 'the system account never changes');
END;

CREATE TRIGGER users_system_row_stays BEFORE DELETE ON users
WHEN OLD.id = 'system'
BEGIN
  SELECT RAISE(ABORT, 'the system account never changes');
END;

-- A suspension deletes the sessions of the account (migration 0003). A sign-in that started
-- before it must not add one afterwards, which would work again when the suspension ends.
CREATE TRIGGER sessions_not_while_suspended BEFORE INSERT ON sessions
WHEN EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND status <> 'active')
BEGIN
  SELECT RAISE(ABORT, 'a suspended account gets no session');
END;

-- The list of accounts, newest first, and the changes of all accounts or of one.
CREATE INDEX users_created ON users (created_at, id);
CREATE INDEX audit_log_action ON audit_log (action, created_at);
CREATE INDEX audit_log_target ON audit_log (target, created_at);
