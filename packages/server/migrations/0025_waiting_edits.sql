-- For the edits that wait for review (decision 0008). The text of an edit is long and comes early
-- in its row, so these queries read only the indexes.

-- Finds the other edits of the same page by the same author. Each entry of an index ends with the
-- rowid, so SQLite can look for the later ones directly.
CREATE INDEX revisions_page_author ON revisions (page_slug, author_id, status);

-- The review queue, in its order, and its count.
CREATE INDEX revisions_pending ON revisions (status, created_at, id, page_slug, author_id)
  WHERE status = 'pending';
