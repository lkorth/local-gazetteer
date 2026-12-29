-- Migration 0021: the photos in the texts of pages (decision 0025).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- Which photos the current text of a page names, like `page_links` for links. A photo is here in
-- any state, because a page has to change when someone decides about it. An id that names no photo
-- is not here. Nothing raises the site version for this table: its rows change only together with
-- the row of the page, which does (decision 0016).
CREATE TABLE page_photos (
  page_slug TEXT NOT NULL REFERENCES pages (slug),
  photo_id TEXT NOT NULL REFERENCES photos (id),
  PRIMARY KEY (page_slug, photo_id)
) WITHOUT ROWID;

CREATE INDEX page_photos_photo ON page_photos (photo_id);

-- Before this version, the address of a photo in a text showed nothing useful, but it was possible.
-- The private addresses under `/account/photos/` and `/admin/photos/` count too. A page that only
-- links to a photo gets a row as well, and its next edit takes it away. CROSS JOIN keeps the order,
-- so that only the few pages with such an address are compared with the photos.
INSERT INTO page_photos (page_slug, photo_id)
  SELECT p.slug, ph.id FROM pages p
  CROSS JOIN revisions r ON r.id = p.current_revision_id
    AND (instr(r.source, '/media/') > 0 OR instr(r.source, '/photos/') > 0)
  CROSS JOIN photos ph ON instr(r.source, ph.id) > 0;
