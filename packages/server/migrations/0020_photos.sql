-- Migration 0020: photos (decision 0024).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- The files are in R2: the sizes under `media/`, and the original without its metadata under
-- `media-originals/`. A row exists only for a photo whose files are stored.
CREATE TABLE photos (
  -- Random, because the address of a photo that waits must not be guessed. No hash of the file.
  id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 32),
  uploader_id TEXT NOT NULL REFERENCES users (id),
  -- For people who cannot see the photo. A deleted photo keeps no words about it.
  description TEXT NOT NULL CHECK ((description = '') = (status = 'deleted')),
  caption TEXT NOT NULL,
  -- Who made the photo. Null for the uploader, whose name can change.
  author TEXT CHECK (author <> ''),
  -- The license, or who gave permission. The license of the site has an address too.
  license TEXT,
  license_url TEXT,
  -- Of the original, with the right side up.
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  -- The widths of the stored sizes, as a JSON list from small to large.
  widths TEXT NOT NULL,
  -- Of the original as it is stored.
  type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('waiting', 'published', 'rejected', 'hidden', 'deleted')),
  -- Every change of the status raises it. A form carries the version that it started from.
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  -- When the photo was public for the first time. Null if it never was.
  published_at TEXT,
  CHECK (status NOT IN ('published', 'hidden') OR published_at IS NOT NULL),
  CHECK (status <> 'deleted' OR
    (caption = '' AND author IS NULL AND license IS NULL AND license_url IS NULL))
);

CREATE INDEX photos_status ON photos (status, created_at, id);
CREATE INDEX photos_uploader ON photos (uploader_id, created_at, id);
CREATE INDEX photos_created ON photos (created_at, id);

-- Photos whose files in R2 may not match their row. The scheduled job compares the two after
-- `due_at` (in milliseconds) and removes the files that no row needs. An upload adds a row here
-- before it writes the first file, and takes it away in the transaction that adds the photo. So
-- there is no reference to `photos`. New sizes of a stored photo do the same. `attempts` above
-- zero means that the job has the photo, and nobody else may rely on its files.
CREATE TABLE photo_cleanup (
  photo_id TEXT NOT NULL PRIMARY KEY,
  due_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);

-- Like a revision, a photo keeps its row: the record of who uploaded it stays.
CREATE TRIGGER photos_no_delete BEFORE DELETE ON photos
BEGIN
  SELECT RAISE(ABORT, 'a photo keeps its row');
END;

CREATE TRIGGER photos_keep_identity BEFORE UPDATE OF id, uploader_id, created_at ON photos
BEGIN
  SELECT RAISE(ABORT, 'the origin of a photo cannot change');
END;

-- The same steps as in `ACTIONS` in core. Nothing brings a deleted photo back, and a photo that
-- readers saw never looks as if it still waited.
CREATE TRIGGER photos_status_steps BEFORE UPDATE OF status ON photos
WHEN OLD.status <> NEW.status AND OLD.status || ' ' || NEW.status NOT IN (
  'waiting published', 'waiting rejected', 'waiting deleted',
  'published hidden', 'published deleted',
  'rejected published', 'rejected deleted',
  'hidden published', 'hidden deleted')
BEGIN
  SELECT RAISE(ABORT, 'a photo cannot go from this status to that one');
END;

CREATE TRIGGER photos_keep_published_at BEFORE UPDATE OF published_at ON photos
WHEN OLD.published_at IS NOT NULL AND NEW.published_at IS NOT OLD.published_at
BEGIN
  SELECT RAISE(ABORT, 'the time when a photo became public stays');
END;

-- Stored pages show photos (decision 0016).
CREATE TRIGGER site_version_photo_insert AFTER INSERT ON photos
WHEN NEW.status = 'published'
BEGIN
  UPDATE site_version SET version = version + 1;
END;

CREATE TRIGGER site_version_photo_update AFTER UPDATE ON photos
BEGIN
  UPDATE site_version SET version = version + 1;
END;
