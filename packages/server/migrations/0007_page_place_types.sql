-- Migration 0007: more than one place type per place (decision 0010, step 4).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- Every place type of each page's current revision, like page_tags. The primary one sets the
-- label of the page.
CREATE TABLE page_place_types (
  page_slug TEXT NOT NULL,
  place_type TEXT NOT NULL,
  is_primary INTEGER NOT NULL CHECK (is_primary IN (0, 1)),
  PRIMARY KEY (page_slug, place_type)
);

CREATE UNIQUE INDEX page_place_types_primary ON page_place_types (page_slug) WHERE is_primary = 1;

INSERT INTO page_place_types (page_slug, place_type, is_primary)
SELECT slug, place_type, 1 FROM pages WHERE place_type IS NOT NULL;

-- The table replaces the column, so a place type is stored in one place only.
DROP INDEX pages_place_type;
ALTER TABLE pages DROP COLUMN place_type;
