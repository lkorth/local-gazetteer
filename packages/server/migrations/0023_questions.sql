-- Migration 0023: questions on pages (decision 0027).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- What people ask about a page. The words never change: the author withdraws a question and asks
-- again. A question is no part of the page's Markdown.
CREATE TABLE questions (
  -- Random, because the address of a question that waits must not be guessed.
  id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 32),
  page_slug TEXT NOT NULL REFERENCES pages (slug),
  author_id TEXT NOT NULL REFERENCES users (id),
  -- Plain text, never Markdown.
  text TEXT NOT NULL CHECK (text <> ''),
  type TEXT NOT NULL CHECK (type IN ('missing', 'source', 'wrong', 'memories')),
  -- The heading of the section as it was when someone asked. Null for the whole page.
  section TEXT CHECK (section <> ''),
  status TEXT NOT NULL
    CHECK (status IN ('waiting', 'open', 'closed', 'rejected', 'hidden', 'withdrawn')),
  -- Why the question is closed. A hidden question keeps it, so that showing it again closes it again.
  closed_as TEXT CHECK (closed_as IN ('answered', 'duplicate', 'unanswerable')),
  -- Every change of the status raises it. A form carries the version that it started from.
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  -- When the question was public for the first time. Null if it never was.
  published_at TEXT,
  closed_at TEXT,
  CHECK ((closed_as IS NULL) = (closed_at IS NULL)),
  CHECK (status <> 'closed' OR closed_as IS NOT NULL),
  CHECK (status IN ('closed', 'hidden') OR closed_as IS NULL),
  CHECK (status NOT IN ('open', 'closed', 'hidden') OR published_at IS NOT NULL)
);

CREATE INDEX questions_status ON questions (status, created_at, id);
CREATE INDEX questions_type ON questions (status, type, created_at, id);
CREATE INDEX questions_page ON questions (page_slug, status, created_at, id);
CREATE INDEX questions_author ON questions (author_id, created_at, id);
CREATE INDEX questions_created ON questions (created_at, id);

-- Which edit answered which question. The transaction that publishes the edit writes it, with a copy
-- of the question's text, and it never changes. It stays if someone opens the question again.
CREATE TABLE question_edits (
  question_id TEXT NOT NULL REFERENCES questions (id),
  revision_id TEXT NOT NULL REFERENCES revisions (id),
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (question_id, revision_id)
) WITHOUT ROWID;

CREATE INDEX question_edits_revision ON question_edits (revision_id);

-- The questions that the author ticked, as a JSON list of ids. An edit that waits for review keeps
-- them here until the approval.
ALTER TABLE revisions ADD COLUMN question_ids TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(question_ids));

CREATE TRIGGER revisions_question_ids_immutable BEFORE UPDATE OF question_ids ON revisions
BEGIN
  SELECT RAISE(ABORT, 'revision content is immutable');
END;

CREATE TRIGGER question_edits_no_update BEFORE UPDATE ON question_edits
BEGIN
  SELECT RAISE(ABORT, 'the record of an answer never changes');
END;

CREATE TRIGGER question_edits_no_delete BEFORE DELETE ON question_edits
BEGIN
  SELECT RAISE(ABORT, 'the record of an answer never changes');
END;

CREATE TRIGGER questions_no_delete BEFORE DELETE ON questions
BEGIN
  SELECT RAISE(ABORT, 'a question keeps its row');
END;

CREATE TRIGGER questions_keep_words
BEFORE UPDATE OF id, page_slug, author_id, text, type, section, created_at ON questions
BEGIN
  SELECT RAISE(ABORT, 'the words of a question never change');
END;

-- The same steps as in `ACTIONS` in core, and `open closed` for an edit that answers. A question that
-- readers saw never looks as if it still waited.
CREATE TRIGGER questions_status_steps BEFORE UPDATE OF status ON questions
WHEN OLD.status <> NEW.status AND OLD.status || ' ' || NEW.status NOT IN (
  'waiting open', 'waiting rejected', 'waiting withdrawn',
  'open closed', 'open hidden', 'open withdrawn',
  'closed open', 'closed hidden',
  'rejected open',
  'hidden open', 'hidden closed')
BEGIN
  SELECT RAISE(ABORT, 'a question cannot go from this status to that one');
END;

CREATE TRIGGER questions_keep_published_at BEFORE UPDATE OF published_at ON questions
WHEN OLD.published_at IS NOT NULL AND NEW.published_at IS NOT OLD.published_at
BEGIN
  SELECT RAISE(ABORT, 'the time when a question became public stays');
END;

-- Stored pages show questions (decision 0016), and the site version is also in the cache key of the
-- pages about questions.
CREATE TRIGGER site_version_question_insert AFTER INSERT ON questions
WHEN NEW.status = 'open'
BEGIN
  UPDATE site_version SET version = version + 1;
END;

CREATE TRIGGER site_version_question_update AFTER UPDATE ON questions
WHEN OLD.status IN ('open', 'closed') OR NEW.status IN ('open', 'closed')
BEGIN
  UPDATE site_version SET version = version + 1;
END;
