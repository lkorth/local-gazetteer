-- Migration 0031: links to other sites that no longer work (decision 0034).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- The addresses of other sites that published pages link to. Only the scheduled job writes them, and
-- no stored page shows them, so nothing here raises the site version. All times are in milliseconds.
CREATE TABLE external_links (
  -- Forms and the audit log name a link by this, and not by an address that someone wrote.
  id TEXT NOT NULL PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  address TEXT NOT NULL UNIQUE,
  -- The job leaves a pause between two checks of one host.
  host TEXT NOT NULL,
  -- The checks in a row that found a problem, what the last of them found, and the time of the first.
  failures INTEGER NOT NULL DEFAULT 0,
  problem TEXT CHECK (problem IN ('not-found', 'no-host')),
  failing_since INTEGER,
  -- The last check with a result.
  checked_at INTEGER,
  -- The last time that a job took the link, also if it stopped before it had a result. A result is
  -- stored only if this is still the time that its job took the link.
  tried_at INTEGER NOT NULL DEFAULT 0,
  next_check_at INTEGER NOT NULL DEFAULT 0,
  CHECK ((failures = 0) = (problem IS NULL) AND (failures = 0) = (failing_since IS NULL))
);

CREATE INDEX external_links_next_check ON external_links (next_check_at);
CREATE INDEX external_links_host ON external_links (host, tried_at);
CREATE INDEX external_links_failures ON external_links (failures);

-- Which pages use which address.
CREATE TABLE external_link_uses (
  link_id TEXT NOT NULL,
  page_slug TEXT NOT NULL,
  PRIMARY KEY (link_id, page_slug)
);

CREATE INDEX external_link_uses_page ON external_link_uses (page_slug);

-- The version of each page that the two tables above come from. The job reads a page again if it has
-- another version by now, whatever changed it.
CREATE TABLE external_link_reads (
  page_slug TEXT NOT NULL PRIMARY KEY,
  revision_id TEXT NOT NULL
);
