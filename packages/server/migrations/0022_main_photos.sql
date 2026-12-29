-- Migration 0022: which photo of a page is its main one (decision 0026).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- For search results, which show it. A publish sets it together with the other references of the
-- page. For existing pages it stays 0 until `rebuildAll` reads their sources, because SQL cannot
-- parse the frontmatter, and a result without its photo is still right.
ALTER TABLE page_photos ADD COLUMN is_main INTEGER NOT NULL DEFAULT 0 CHECK (is_main IN (0, 1));

CREATE UNIQUE INDEX page_photos_main ON page_photos (page_slug) WHERE is_main = 1;
