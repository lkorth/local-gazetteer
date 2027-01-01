-- Migration 0034: reports from readers (decision 0041).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- A closed report keeps its row for a while, so that someone can open it again. Who closed it and how is
-- only in the audit log, which has neither the text nor the sender. No stored page shows a report, so
-- nothing here raises the site version.
CREATE TABLE reports (
  id TEXT NOT NULL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('page', 'photo', 'question', 'version')),
  -- The slug of the page, or the id of the photo, the question or the revision.
  target TEXT NOT NULL,
  -- One of `REPORT_REASONS` in core.
  reason TEXT NOT NULL,
  -- Plain text, never Markdown.
  text TEXT NOT NULL CHECK (text <> ''),
  -- Null for someone without an account. Nothing else says who it was.
  reporter_id TEXT REFERENCES users (id),
  created_at TEXT NOT NULL,
  -- Null while it's open.
  closed_at TEXT
);

CREATE INDEX reports_target ON reports (kind, target);
