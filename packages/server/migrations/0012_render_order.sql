-- Migration 0012: the order of renders, and renders that are tried again (decision 0016).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- One number for everything that pages are rendered from. A render reads it before it reads
-- anything else and stores it with the page, and a stored page never gives way to one with a
-- lower number. Triggers raise it, so no write can forget to.
CREATE TABLE site_version (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL
);
INSERT INTO site_version (id, version) VALUES (1, 1);

-- Every publish writes its row in `pages`, in the transaction that writes its links, tags,
-- place types and event categories.
CREATE TRIGGER site_version_page_insert AFTER INSERT ON pages
BEGIN
  UPDATE site_version SET version = version + 1;
END;

CREATE TRIGGER site_version_page_update AFTER UPDATE ON pages
BEGIN
  UPDATE site_version SET version = version + 1;
END;

CREATE TRIGGER site_version_vocabulary_insert AFTER INSERT ON vocabulary
BEGIN
  UPDATE site_version SET version = version + 1;
END;

CREATE TRIGGER site_version_vocabulary_update AFTER UPDATE ON vocabulary
BEGIN
  UPDATE site_version SET version = version + 1;
END;

-- A publish now queues its pages too, and takes them off after it rendered them.

-- The site version when a change last asked for the page. Only a render that read this version
-- or a later one takes the page off the queue. It replaces the id of the change, which did not
-- say whether the render saw that change.
ALTER TABLE render_queue ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE render_queue DROP COLUMN change_id;
-- How often a render of the page was started since a change last asked for it.
ALTER TABLE render_queue ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
-- No scheduled job or publish renders the page before this time, in milliseconds since 1970.
-- It keeps two requests from the same work, and spaces out the attempts of a page that
-- always fails.
ALTER TABLE render_queue ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0;
