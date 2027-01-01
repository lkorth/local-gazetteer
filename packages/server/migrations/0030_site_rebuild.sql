-- Migration 0030: an admin renders every page again, in parts (decision 0033).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- The rebuild that runs, or the last one. Each request that carries it on reads where it is from
-- here, so it goes on after a Worker stopped halfway.
CREATE TABLE site_rebuild (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- The row of the audit log for the press of the button. It has the person and the time.
  run TEXT NOT NULL,
  step TEXT NOT NULL CHECK (step IN ('queue', 'pages', 'search', 'remove', 'done')),
  -- Every stored page from before the rebuild has a lower version.
  version INTEGER NOT NULL DEFAULT 0,
  -- How many pages the rebuild queued.
  total INTEGER NOT NULL DEFAULT 0,
  -- The last page whose search row is written.
  search_after TEXT NOT NULL DEFAULT '',
  -- A hash of the file names and the settings that stored pages show, from when it started.
  look TEXT NOT NULL,
  finished_at TEXT
);

-- 1 for a page that only the rebuild asked for. It keeps the mark until it's done or a change asks
-- for it.
ALTER TABLE render_queue ADD COLUMN rebuild INTEGER NOT NULL DEFAULT 0 CHECK (rebuild IN (0, 1));

-- A rebuild puts every page of the site in the queue, and each request looks for the next ones.
CREATE INDEX render_queue_next ON render_queue (rebuild, attempts, id);
