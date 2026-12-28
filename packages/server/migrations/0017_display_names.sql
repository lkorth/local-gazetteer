-- Migration 0017: people change their display name, and see their own edits (decision 0022).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- The home page and the recent changes show the names of authors, so a new name raises the site
-- version, like a change to a page (migration 0012). Sign-ins, promotions and suspensions also
-- write to `users`, and no stored page shows any of that. A new account has no edits yet.
CREATE TRIGGER site_version_name_update AFTER UPDATE OF display_name ON users
WHEN NEW.display_name IS NOT OLD.display_name
BEGIN
  UPDATE site_version SET version = version + 1;
END;

-- For the list of someone's own edits, newest first.
CREATE INDEX revisions_author_created ON revisions (author_id, created_at, id);
