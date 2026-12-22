-- Migration 0009: event categories, Schema.org types, and what a page is in the search index
-- (decision 0010, step 7).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- SQLite cannot change a CHECK or a generated column, so the table is made again, with one
-- more kind and one more column. Dropping the old table drops its index and its triggers.
CREATE TABLE vocabulary_new (
  kind TEXT NOT NULL CHECK (kind IN ('area', 'group', 'place-type', 'event-category', 'tag')),
  -- Permanent. A name can change, a slug never does. The same rules as isValidSlug in core:
  -- lowercase ASCII letters, digits and single hyphens, at most 100 characters.
  slug TEXT NOT NULL CHECK (
    length(slug) BETWEEN 1 AND 100 AND slug NOT GLOB '*[^a-z0-9-]*'
    AND slug NOT LIKE '-%' AND slug NOT LIKE '%-' AND slug NOT LIKE '%--%'
  ),
  name TEXT NOT NULL CHECK (length(name) > 0 AND name = trim(name)),
  -- NULL means the name plus "s".
  plural TEXT CHECK (plural IS NULL OR (length(plural) > 0 AND plural = trim(plural))),
  -- The group of a place type. Only place types have one.
  parent TEXT CHECK ((kind = 'place-type') = (parent IS NOT NULL)),
  -- Search words for the editor, as a JSON array of lower case strings.
  terms TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(terms) AND json_type(terms) = 'array'),
  -- The Schema.org type of a place type, for structured data. NULL means Place. Core has the
  -- list of types.
  schema_type TEXT CHECK (schema_type IS NULL OR (kind = 'place-type' AND length(schema_type) > 0)),
  -- Display order within the kind.
  position INTEGER NOT NULL,
  -- Only tags are proposed and then approved or rejected.
  status TEXT NOT NULL DEFAULT 'active' CHECK (
    status IN ('active', 'retired') OR (kind = 'tag' AND status IN ('proposed', 'rejected'))
  ),
  -- The entry that takes the place of a retired one, in the same path.
  replacement TEXT CHECK (replacement IS NULL OR (status = 'retired' AND replacement <> slug)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- The first segment of the entry's URL. Groups and place types share /types/.
  path TEXT GENERATED ALWAYS AS (
    CASE kind
      WHEN 'area' THEN 'areas'
      WHEN 'tag' THEN 'tags'
      WHEN 'event-category' THEN 'events'
      WHEN 'group' THEN 'types'
      WHEN 'place-type' THEN 'types'
    END
  ) VIRTUAL,
  PRIMARY KEY (kind, slug)
);

INSERT INTO vocabulary_new
  (kind, slug, name, plural, parent, terms, position, status, replacement, created_at, updated_at)
SELECT kind, slug, name, plural, parent, terms, position, status, replacement, created_at, updated_at
FROM vocabulary;

DROP TABLE vocabulary;
ALTER TABLE vocabulary_new RENAME TO vocabulary;

-- The engine's default place types get the type that a new site starts with.
-- The new time makes an admin form that was open before the migration a conflict. Such a form
-- has no field for the type, so a save would remove it.
WITH defaults (slug, schema_type) AS (
  VALUES
    ('restaurant', 'Restaurant'),
    ('cafe', 'CafeOrCoffeeShop'),
    ('bar', 'BarOrPub'),
    ('bakery', 'Bakery'),
    ('shop', 'Store'),
    ('grocery', 'GroceryStore'),
    ('hardware-store', 'HardwareStore'),
    ('park', 'Park'),
    ('playground', 'Playground'),
    ('civic', 'GovernmentBuilding'),
    ('library', 'Library'),
    ('post-office', 'PostOffice'),
    ('fire-station', 'FireStation'),
    ('community-center', 'CivicStructure'),
    ('cemetery', 'Cemetery'),
    ('worship', 'PlaceOfWorship'),
    ('historic-building', 'LandmarksOrHistoricalBuildings'),
    ('monument', 'LandmarksOrHistoricalBuildings'),
    ('museum', 'Museum'),
    ('theater', 'CivicStructure'),
    ('school', 'School'),
    ('college', 'CollegeOrUniversity'),
    ('childcare', 'ChildCare'),
    ('clinic', 'MedicalClinic'),
    ('pharmacy', 'Pharmacy'),
    ('hospital', 'Hospital'),
    ('farm-stand', 'Store'),
    ('sports-field', 'SportsActivityLocation'),
    ('swimming-pool', 'PublicSwimmingPool'),
    ('gym', 'ExerciseGym'),
    ('golf-course', 'GolfCourse'),
    ('hotel', 'LodgingBusiness'),
    ('campground', 'Campground'),
    ('bank', 'BankOrCreditUnion'),
    ('repair-shop', 'LocalBusiness'),
    ('salon', 'BeautySalon'),
    ('office', 'LocalBusiness'),
    ('gas-station', 'GasStation'),
    ('station', 'CivicStructure'),
    ('parking', 'ParkingFacility')
)
UPDATE vocabulary SET schema_type = defaults.schema_type,
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM defaults WHERE vocabulary.kind = 'place-type' AND vocabulary.slug = defaults.slug;

-- A change that read the vocabulary before the migration must start again.
UPDATE vocabulary_state SET version = version + 1;

-- The rest of the table is the same as in migrations 0005 and 0006.

-- One slug names one entry per path, so /types/<slug> is never ambiguous.
CREATE UNIQUE INDEX vocabulary_path ON vocabulary (path, slug);

-- Entries are retired, never deleted, because pages keep naming them.
CREATE TRIGGER vocabulary_no_delete BEFORE DELETE ON vocabulary
BEGIN
  SELECT RAISE(ABORT, 'vocabulary entries are retired, never deleted');
END;

CREATE TRIGGER vocabulary_slug_permanent BEFORE UPDATE OF kind, slug ON vocabulary
WHEN OLD.kind IS NOT NEW.kind OR OLD.slug IS NOT NEW.slug
BEGIN
  SELECT RAISE(ABORT, 'the kind and slug of a vocabulary entry never change');
END;

-- An active place type belongs to an active group.
CREATE TRIGGER vocabulary_parent_insert BEFORE INSERT ON vocabulary
WHEN NEW.parent IS NOT NULL AND NEW.status = 'active' AND NOT EXISTS (
  SELECT 1 FROM vocabulary WHERE kind = 'group' AND slug = NEW.parent AND status = 'active'
)
BEGIN
  SELECT RAISE(ABORT, 'a place type needs an active group');
END;

-- Also on a change of status, so a place type cannot become active again in a retired group.
CREATE TRIGGER vocabulary_parent_update BEFORE UPDATE OF parent, status ON vocabulary
WHEN NEW.parent IS NOT NULL AND NEW.status = 'active' AND NOT EXISTS (
  SELECT 1 FROM vocabulary WHERE kind = 'group' AND slug = NEW.parent AND status = 'active'
)
BEGIN
  SELECT RAISE(ABORT, 'a place type needs an active group');
END;

-- A group retires only after its place types moved or retired.
CREATE TRIGGER vocabulary_group_retire BEFORE UPDATE OF status ON vocabulary
WHEN OLD.kind = 'group' AND NEW.status <> 'active' AND EXISTS (
  SELECT 1 FROM vocabulary WHERE kind = 'place-type' AND parent = OLD.slug AND status = 'active'
)
BEGIN
  SELECT RAISE(ABORT, 'a group with active place types cannot retire');
END;

-- A replacement is an active entry of the same kind, so a lookup always takes one step.
CREATE TRIGGER vocabulary_replacement_insert BEFORE INSERT ON vocabulary
WHEN NEW.replacement IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM vocabulary WHERE kind = NEW.kind AND slug = NEW.replacement AND status = 'active'
)
BEGIN
  SELECT RAISE(ABORT, 'a replacement is an active entry of the same kind');
END;

CREATE TRIGGER vocabulary_replacement_update BEFORE UPDATE OF status, replacement ON vocabulary
WHEN NEW.replacement IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM vocabulary WHERE kind = NEW.kind AND slug = NEW.replacement AND status = 'active'
)
BEGIN
  SELECT RAISE(ABORT, 'a replacement is an active entry of the same kind');
END;

-- An entry retires only after the entries that name it as their replacement moved on.
CREATE TRIGGER vocabulary_replacement_retire BEFORE UPDATE OF status ON vocabulary
WHEN OLD.status = 'active' AND NEW.status <> 'active' AND EXISTS (
  SELECT 1 FROM vocabulary WHERE kind = OLD.kind AND replacement = OLD.slug
)
BEGIN
  SELECT RAISE(ABORT, 'an entry that replaces others cannot retire');
END;

CREATE TRIGGER vocabulary_version_insert AFTER INSERT ON vocabulary
BEGIN
  UPDATE vocabulary_state SET version = version + 1;
END;

CREATE TRIGGER vocabulary_version_update AFTER UPDATE ON vocabulary
BEGIN
  UPDATE vocabulary_state SET version = version + 1;
END;

-- The event categories of each page's current revision, like page_tags.
CREATE TABLE page_event_categories (
  page_slug TEXT NOT NULL,
  category TEXT NOT NULL,
  PRIMARY KEY (page_slug, category)
);

-- A change of an entry looks up the pages that name it.
CREATE INDEX page_event_categories_category ON page_event_categories (category);
CREATE INDEX page_place_types_place_type ON page_place_types (place_type);

-- The names of the page's place types and event categories, separated by spaces. An FTS5
-- table cannot get another column, so both indexes of migration 0004 are made again.
DROP TRIGGER search_documents_insert;
DROP TRIGGER search_documents_delete;
DROP TRIGGER search_documents_update;
DROP TABLE page_search;
DROP TABLE page_suggest;

ALTER TABLE search_documents ADD COLUMN kinds TEXT NOT NULL DEFAULT '';

-- No page has an event category yet.
UPDATE search_documents SET kinds = (
  SELECT COALESCE(group_concat(names, ' '), '') FROM (
    SELECT DISTINCT shown.name || ' ' || COALESCE(shown.plural, shown.name || 's') AS names
    FROM page_place_types t
    JOIN vocabulary named ON named.kind = 'place-type' AND named.slug = t.place_type
    JOIN vocabulary shown ON shown.kind = 'place-type' AND shown.status = 'active'
      AND shown.slug = COALESCE(named.replacement, named.slug)
    WHERE t.page_slug = search_documents.slug ORDER BY names
  )
);

-- Two full-text indexes of search_documents. They store no copy of the text: snippets read
-- it from search_documents. The triggers below keep both in step with that table.
-- `remove_diacritics` lets "cafe" find "café". The prefix indexes make short prefixes fast.

-- The index of the search page. `porter` stores the stem of each word, so other forms of a
-- word match: "library" finds "libraries".
CREATE VIRTUAL TABLE page_search USING fts5(
  slug UNINDEXED,
  title,
  summary,
  tags,
  kinds,
  body,
  content = 'search_documents',
  content_rowid = 'id',
  prefix = '2 3',
  tokenize = 'porter unicode61 remove_diacritics 2'
);

-- The index of suggestions while a reader types. It stores words as written: a stem can
-- differ from the start of its word ("shopping" becomes "shop"), so in the stemmed index
-- "shopp" would find nothing.
CREATE VIRTUAL TABLE page_suggest USING fts5(
  slug UNINDEXED,
  title,
  summary,
  tags,
  kinds,
  body,
  content = 'search_documents',
  content_rowid = 'id',
  prefix = '2 3',
  tokenize = 'unicode61 remove_diacritics 2'
);

INSERT INTO page_search (page_search) VALUES ('rebuild');
INSERT INTO page_suggest (page_suggest) VALUES ('rebuild');

CREATE TRIGGER search_documents_insert AFTER INSERT ON search_documents BEGIN
  INSERT INTO page_search (rowid, slug, title, summary, tags, kinds, body)
  VALUES (new.id, new.slug, new.title, new.summary, new.tags, new.kinds, new.body);
  INSERT INTO page_suggest (rowid, slug, title, summary, tags, kinds, body)
  VALUES (new.id, new.slug, new.title, new.summary, new.tags, new.kinds, new.body);
END;

CREATE TRIGGER search_documents_delete AFTER DELETE ON search_documents BEGIN
  INSERT INTO page_search (page_search, rowid, slug, title, summary, tags, kinds, body)
  VALUES ('delete', old.id, old.slug, old.title, old.summary, old.tags, old.kinds, old.body);
  INSERT INTO page_suggest (page_suggest, rowid, slug, title, summary, tags, kinds, body)
  VALUES ('delete', old.id, old.slug, old.title, old.summary, old.tags, old.kinds, old.body);
END;

CREATE TRIGGER search_documents_update AFTER UPDATE ON search_documents BEGIN
  INSERT INTO page_search (page_search, rowid, slug, title, summary, tags, kinds, body)
  VALUES ('delete', old.id, old.slug, old.title, old.summary, old.tags, old.kinds, old.body);
  INSERT INTO page_suggest (page_suggest, rowid, slug, title, summary, tags, kinds, body)
  VALUES ('delete', old.id, old.slug, old.title, old.summary, old.tags, old.kinds, old.body);
  INSERT INTO page_search (rowid, slug, title, summary, tags, kinds, body)
  VALUES (new.id, new.slug, new.title, new.summary, new.tags, new.kinds, new.body);
  INSERT INTO page_suggest (rowid, slug, title, summary, tags, kinds, body)
  VALUES (new.id, new.slug, new.title, new.summary, new.tags, new.kinds, new.body);
END;
