-- Migration 0029: versions whose text a moderator hid (decision 0031).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- 1 if a moderator hid the source and the summary of this version. Both stay in their columns, because
-- a revision never changes. Who hid it and why is in the audit log, with one row for each version.
ALTER TABLE revisions ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1));

-- The mark changes only after the audit log says who changes it, in the same transaction: the last row
-- about this version has to name the same change, and an active moderator or admin. Core can be
-- stricter (`canShowVersions`), and the statement that writes the row checks that.
CREATE TRIGGER revisions_hidden_by_moderator BEFORE UPDATE OF hidden ON revisions
WHEN NEW.hidden <> OLD.hidden AND NOT EXISTS (
  SELECT 1 FROM audit_log l JOIN users u ON u.id = l.actor_id
  WHERE l.rowid = (SELECT MAX(c.rowid) FROM audit_log c
      WHERE c.target = NEW.id AND c.action IN ('revision.hide', 'revision.show'))
    AND l.action = IIF(NEW.hidden = 1, 'revision.hide', 'revision.show')
    AND u.trust_level IN ('moderator', 'admin') AND u.status = 'active'
)
BEGIN
  SELECT RAISE(ABORT, 'only a moderator can hide a version or show it again');
END;

-- Readers see the current version, so nobody hides it, and nobody publishes a hidden one.
CREATE TRIGGER revisions_current_stays_visible BEFORE UPDATE OF hidden ON revisions
WHEN NEW.hidden = 1
  AND EXISTS (SELECT 1 FROM pages WHERE slug = NEW.page_slug AND current_revision_id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'the current version of a page cannot be hidden');
END;

CREATE TRIGGER pages_insert_visible_version BEFORE INSERT ON pages
WHEN (SELECT hidden FROM revisions WHERE id = NEW.current_revision_id) = 1
BEGIN
  SELECT RAISE(ABORT, 'a hidden version cannot be published');
END;

CREATE TRIGGER pages_update_visible_version BEFORE UPDATE OF current_revision_id ON pages
WHEN (SELECT hidden FROM revisions WHERE id = NEW.current_revision_id) = 1
BEGIN
  SELECT RAISE(ABORT, 'a hidden version cannot be published');
END;

-- A hidden edit is never in the review queue, so whoever hides one that waits rejects it first.
CREATE TRIGGER revisions_hidden_never_waits BEFORE UPDATE OF hidden, status ON revisions
WHEN NEW.hidden = 1 AND NEW.status = 'pending'
BEGIN
  SELECT RAISE(ABORT, 'a hidden version cannot wait for review');
END;

CREATE TRIGGER revisions_start_visible BEFORE INSERT ON revisions
WHEN NEW.hidden = 1
BEGIN
  SELECT RAISE(ABORT, 'a new version is never hidden');
END;

-- The home page and the recent changes show the summaries of published edits (decision 0016).
CREATE TRIGGER site_version_revision_hidden AFTER UPDATE OF hidden ON revisions
WHEN NEW.hidden <> OLD.hidden AND NEW.status = 'published'
BEGIN
  UPDATE site_version SET version = version + 1;
END;
