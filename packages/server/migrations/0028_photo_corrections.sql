-- Migration 0028: corrections of the details of a photo that wait for review (decision 0024).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- What the uploader of a public photo wants to change, until someone approves it, rejects it or takes
-- it back. Then the row goes, because it has their words. The audit log keeps which details it was
-- about, who sent it and who decided. At most one waits for each photo, and a newer one replaces it.
CREATE TABLE photo_corrections (
  photo_id TEXT NOT NULL PRIMARY KEY REFERENCES photos (id),
  -- Another one for each correction, so nobody approves a newer one than they saw.
  id TEXT NOT NULL CHECK (length(id) = 32),
  -- The new values of the details that change, by their names in `PhotoDetails` in core.
  changes TEXT NOT NULL CHECK (json_type(changes) = 'object'),
  created_at TEXT NOT NULL
);

CREATE INDEX photo_corrections_created ON photo_corrections (created_at, photo_id);

-- A deleted photo keeps no words about it. The database does this, so that it also holds for a
-- Worker from before this migration.
CREATE TRIGGER photos_deleted_without_correction AFTER UPDATE OF status ON photos
WHEN NEW.status = 'deleted'
BEGIN
  DELETE FROM photo_corrections WHERE photo_id = NEW.id;
END;

CREATE TRIGGER photo_corrections_not_of_deleted BEFORE INSERT ON photo_corrections
WHEN (SELECT status FROM photos WHERE id = NEW.photo_id) = 'deleted'
BEGIN
  SELECT RAISE(ABORT, 'a deleted photo has no correction');
END;
