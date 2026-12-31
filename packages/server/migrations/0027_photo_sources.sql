-- Migration 0027: the web address of the original of a photo (decision 0024).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- Null for a photo of the uploader, and if nobody said where the original is.
ALTER TABLE photos ADD COLUMN source_url TEXT CHECK (source_url <> '');

-- A deleted photo keeps no words about it. The table has a CHECK for the other columns, but a CHECK
-- here would stop a Worker from before this migration from deleting a photo, because that Worker
-- doesn't empty this column. So the database empties it.
CREATE TRIGGER photos_deleted_without_source AFTER UPDATE ON photos
WHEN NEW.status = 'deleted' AND NEW.source_url IS NOT NULL
BEGIN
  UPDATE photos SET source_url = NULL WHERE id = NEW.id;
END;

CREATE TRIGGER photos_insert_without_source BEFORE INSERT ON photos
WHEN NEW.status = 'deleted' AND NEW.source_url IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'a deleted photo has no source');
END;
