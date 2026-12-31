-- Migration 0024: answers in plain words (decision 0027).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- What people answer to a question without editing its page. The words never change: the author
-- withdraws an answer and writes another one. Readers see a published answer only as long as they can
-- see its question, so nothing happens to the answers when a question is hidden or closed.
CREATE TABLE question_answers (
  -- Random, because the address of an answer that waits must not be guessed.
  id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 32),
  -- `D1AnswerRepository.insert` relies on the order of the next three columns.
  author_id TEXT NOT NULL REFERENCES users (id),
  -- Plain text, never Markdown.
  text TEXT NOT NULL CHECK (text <> ''),
  question_id TEXT NOT NULL REFERENCES questions (id),
  status TEXT NOT NULL
    CHECK (status IN ('waiting', 'published', 'rejected', 'hidden', 'withdrawn')),
  -- Every change of the status raises it. A form carries the version that it started from.
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE INDEX question_answers_question ON question_answers (question_id, status, created_at, id);
CREATE INDEX question_answers_status ON question_answers (status, created_at, id);
CREATE INDEX question_answers_author ON question_answers (author_id, created_at, id);

CREATE TRIGGER question_answers_no_delete BEFORE DELETE ON question_answers
BEGIN
  SELECT RAISE(ABORT, 'an answer keeps its row');
END;

CREATE TRIGGER question_answers_keep_words
BEFORE UPDATE OF id, author_id, text, question_id, created_at ON question_answers
BEGIN
  SELECT RAISE(ABORT, 'the words of an answer never change');
END;

-- The same steps as in `ACTIONS` in `answers.ts` in core.
CREATE TRIGGER question_answers_status_steps BEFORE UPDATE OF status ON question_answers
WHEN OLD.status <> NEW.status AND OLD.status || ' ' || NEW.status NOT IN (
  'waiting published', 'waiting rejected', 'waiting withdrawn',
  'published hidden', 'published withdrawn',
  'rejected published',
  'hidden published')
BEGIN
  SELECT RAISE(ABORT, 'an answer cannot go from this status to that one');
END;

-- Stored pages show which questions have an answer (decision 0016), and the site version is also in
-- the cache key of the pages about questions.
CREATE TRIGGER site_version_question_answer_insert AFTER INSERT ON question_answers
WHEN NEW.status = 'published'
BEGIN
  UPDATE site_version SET version = version + 1;
END;

CREATE TRIGGER site_version_question_answer_update AFTER UPDATE ON question_answers
WHEN OLD.status = 'published' OR NEW.status = 'published'
BEGIN
  UPDATE site_version SET version = version + 1;
END;
