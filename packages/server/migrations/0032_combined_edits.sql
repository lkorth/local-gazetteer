-- Migration 0032: edits that were approved together with newer changes of the page (decision 0035).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- The edit that waited for review, if this version has its changes together with what other people
-- published in the meantime. A reviewer approved exactly this version. The edit itself stays as its
-- author sent it.
ALTER TABLE revisions ADD COLUMN combines TEXT REFERENCES revisions (id);

-- An edit goes live at most once.
CREATE UNIQUE INDEX revisions_combines ON revisions (combines) WHERE combines IS NOT NULL;

CREATE TRIGGER revisions_combines_immutable BEFORE UPDATE OF combines ON revisions
BEGIN
  SELECT RAISE(ABORT, 'revision content is immutable');
END;

-- Nobody can publish words in the name of someone else with this: the edit has to be by the same author,
-- on the same page, and wait for review. The version starts as one that waits, and the approval in the
-- same transaction publishes it. So the checks of an approval apply.
CREATE TRIGGER revisions_combine_waiting_edit BEFORE INSERT ON revisions
WHEN NEW.combines IS NOT NULL AND (NEW.status <> 'pending' OR NOT EXISTS (
  SELECT 1 FROM revisions e WHERE e.id = NEW.combines AND e.page_slug = NEW.page_slug
    AND e.author_id = NEW.author_id AND e.status = 'pending' AND e.hidden = 0
))
BEGIN
  SELECT RAISE(ABORT, 'only an edit that waits can go live with newer changes');
END;

-- An edit that went live with newer changes keeps its status, because nobody rejected it. It doesn't wait
-- any more, so a moderator can hide it as it is.
DROP TRIGGER revisions_hidden_never_waits;
CREATE TRIGGER revisions_hidden_never_waits BEFORE UPDATE OF hidden, status ON revisions
WHEN NEW.hidden = 1 AND NEW.status = 'pending'
  AND NOT EXISTS (SELECT 1 FROM revisions live WHERE live.combines = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'a hidden version cannot wait for review');
END;
