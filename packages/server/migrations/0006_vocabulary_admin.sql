-- Migration 0006: changes to the vocabulary from the admin pages (decision 0010, step 3).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- A replacement is an active entry of the same kind, so a lookup always takes one step.
CREATE TRIGGER vocabulary_replacement_insert BEFORE INSERT ON vocabulary
WHEN NEW.replacement IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM vocabulary WHERE kind = NEW.kind AND slug = NEW.replacement AND status = 'active'
)
BEGIN
  SELECT RAISE(ABORT, 'a replacement is an active entry of the same kind');
END;

CREATE TRIGGER vocabulary_replacement_update BEFORE UPDATE OF status, replacement ON vocabulary
WHEN NEW.replacement IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM vocabulary WHERE kind = NEW.kind AND slug = NEW.replacement AND status = 'active'
)
BEGIN
  SELECT RAISE(ABORT, 'a replacement is an active entry of the same kind');
END;

-- An entry retires only after the entries that name it as their replacement moved on.
CREATE TRIGGER vocabulary_replacement_retire BEFORE UPDATE OF status ON vocabulary
WHEN OLD.status = 'active' AND NEW.status <> 'active' AND EXISTS (
  SELECT 1 FROM vocabulary WHERE kind = OLD.kind AND replacement = OLD.slug
)
BEGIN
  SELECT RAISE(ABORT, 'an entry that replaces others cannot retire');
END;

-- What a change did, as JSON, for example the old and the new name of an entry. Never
-- personal data.
ALTER TABLE audit_log ADD COLUMN detail TEXT CHECK (detail IS NULL OR json_valid(detail));

-- Static pages that a change to the vocabulary made stale and that are not rendered yet.
-- The change writes these rows in its own transaction, and a request renders them in parts,
-- so a popular entry never needs more work than one request can do. The id keeps the order.
CREATE TABLE render_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- The storage key of the page, so a page waits at most once.
  key TEXT NOT NULL UNIQUE,
  -- The render target, as JSON.
  target TEXT NOT NULL CHECK (json_valid(target)),
  -- The change that last asked for the page. A page leaves the queue only if no newer
  -- change asked for it while it rendered.
  change_id TEXT NOT NULL
);

-- One number for the whole vocabulary, which every write raises. A change of one entry
-- decides which pages to render from all entries, so it commits only if no other change
-- came between. Triggers raise it, so no write can forget to.
CREATE TABLE vocabulary_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL
);
INSERT INTO vocabulary_state (id, version) VALUES (1, 0);

CREATE TRIGGER vocabulary_version_insert AFTER INSERT ON vocabulary
BEGIN
  UPDATE vocabulary_state SET version = version + 1;
END;

CREATE TRIGGER vocabulary_version_update AFTER UPDATE ON vocabulary
BEGIN
  UPDATE vocabulary_state SET version = version + 1;
END;
