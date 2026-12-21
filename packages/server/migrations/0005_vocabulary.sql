-- Migration 0005: the vocabulary (decision 0010).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- Every entry that classifies pages: areas, groups, place types and tags. The bootstrap
-- command loads the instance's seed into this table once, and admin pages change it later.
CREATE TABLE vocabulary (
  kind TEXT NOT NULL CHECK (kind IN ('area', 'group', 'place-type', 'tag')),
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
      WHEN 'group' THEN 'types'
      WHEN 'place-type' THEN 'types'
    END
  ) VIRTUAL,
  PRIMARY KEY (kind, slug)
);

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

-- A suspended account is never promoted (docs/security.md). Lower trust levels stay possible.
CREATE TRIGGER users_suspended_never_promoted BEFORE UPDATE OF trust_level ON users
WHEN NEW.status <> 'active' AND (
  CASE NEW.trust_level WHEN 'new' THEN 0 WHEN 'trusted' THEN 1 WHEN 'moderator' THEN 2 ELSE 3 END
) > (
  CASE OLD.trust_level WHEN 'new' THEN 0 WHEN 'trusted' THEN 1 WHEN 'moderator' THEN 2 ELSE 3 END
)
BEGIN
  SELECT RAISE(ABORT, 'a suspended account is never promoted');
END;

-- One row, written by the bootstrap in the same transaction as the vocabulary. Its primary
-- key makes a second bootstrap fail, even one that runs at the same moment.
CREATE TABLE instance_bootstrap (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  bootstrapped_at TEXT NOT NULL
);
