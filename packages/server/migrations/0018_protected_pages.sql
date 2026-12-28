-- Migration 0018: protected pages, whose changes need approval (decision 0023).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- The protected pages: edits by new and trusted accounts wait for a moderator or an admin. Who
-- protected a page and why is in the audit log. This is not a column of `pages`, because a write
-- to `pages` raises the site version, and no stored page shows the protection.
CREATE TABLE protected_pages (
  slug TEXT NOT NULL PRIMARY KEY REFERENCES pages (slug)
);

-- A request reads whether the page is protected before it stores the edit, and a moderator can
-- protect the page in between. The transaction of the edit then fails here, and the request
-- stores the edit for review. The roles are those of `canProtectPages` in core. The trigger runs
-- after the insert, so `revisions_one_child` is checked first: an edit of an old version is a
-- conflict, also if the page got protected.
CREATE TRIGGER revisions_respect_protection AFTER INSERT ON revisions
WHEN NEW.status = 'published'
  AND EXISTS (SELECT 1 FROM protected_pages WHERE slug = NEW.page_slug)
  AND NOT EXISTS (
    SELECT 1 FROM users
    WHERE id = NEW.author_id AND trust_level IN ('moderator', 'admin') AND status = 'active'
  )
BEGIN
  SELECT RAISE(ABORT, 'changes to this page need approval');
END;
