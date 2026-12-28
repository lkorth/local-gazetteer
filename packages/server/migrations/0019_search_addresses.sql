-- Migration 0019: addresses in the search index (decision 0015).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- The address of the page as it stands in `pages`: the street, and the locality if the page
-- names one. A page that names none is in the locality of the configuration, which would match
-- nearly every place, and so would the postal code. An FTS5 table cannot get another column, so
-- both indexes of migration 0009 are made again.
DROP TRIGGER search_documents_insert;
DROP TRIGGER search_documents_delete;
DROP TRIGGER search_documents_update;
DROP TABLE page_search;
DROP TABLE page_suggest;

ALTER TABLE search_documents ADD COLUMN address TEXT NOT NULL DEFAULT '';

-- The same value as `addressTextOf` in d1-repository.ts, which every publish and rebuild writes.
-- The two characters mark matches in search results, so no indexed text may contain them.
-- Only pages with a street, because an update writes the whole row again, with the text.
UPDATE search_documents SET address = (
  SELECT replace(replace(
    address_street || COALESCE(', ' || address_locality, ''), char(57344), ''), char(57345), '')
  FROM pages WHERE pages.slug = search_documents.slug
)
WHERE slug IN (SELECT slug FROM pages WHERE address_street IS NOT NULL);

-- Two full-text indexes of search_documents. They store no copy of the text: snippets read
-- it from search_documents. The triggers below keep both in step with that table.
-- `remove_diacritics` lets "cafe" find "café". The prefix indexes make short prefixes fast.
-- `address` comes last, so the queries of the Worker from before this migration, which name
-- columns by position, keep working until the new one is live.

-- The index of the search page. `porter` stores the stem of each word, so other forms of a
-- word match: "library" finds "libraries".
CREATE VIRTUAL TABLE page_search USING fts5(
  slug UNINDEXED,
  title,
  summary,
  tags,
  kinds,
  body,
  address,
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
  address,
  content = 'search_documents',
  content_rowid = 'id',
  prefix = '2 3',
  tokenize = 'unicode61 remove_diacritics 2'
);

INSERT INTO page_search (page_search) VALUES ('rebuild');
INSERT INTO page_suggest (page_suggest) VALUES ('rebuild');

CREATE TRIGGER search_documents_insert AFTER INSERT ON search_documents BEGIN
  INSERT INTO page_search (rowid, slug, title, summary, tags, kinds, body, address)
  VALUES (new.id, new.slug, new.title, new.summary, new.tags, new.kinds, new.body, new.address);
  INSERT INTO page_suggest (rowid, slug, title, summary, tags, kinds, body, address)
  VALUES (new.id, new.slug, new.title, new.summary, new.tags, new.kinds, new.body, new.address);
END;

CREATE TRIGGER search_documents_delete AFTER DELETE ON search_documents BEGIN
  INSERT INTO page_search (page_search, rowid, slug, title, summary, tags, kinds, body, address)
  VALUES ('delete', old.id, old.slug, old.title, old.summary, old.tags, old.kinds, old.body, old.address);
  INSERT INTO page_suggest (page_suggest, rowid, slug, title, summary, tags, kinds, body, address)
  VALUES ('delete', old.id, old.slug, old.title, old.summary, old.tags, old.kinds, old.body, old.address);
END;

CREATE TRIGGER search_documents_update AFTER UPDATE ON search_documents BEGIN
  INSERT INTO page_search (page_search, rowid, slug, title, summary, tags, kinds, body, address)
  VALUES ('delete', old.id, old.slug, old.title, old.summary, old.tags, old.kinds, old.body, old.address);
  INSERT INTO page_suggest (page_suggest, rowid, slug, title, summary, tags, kinds, body, address)
  VALUES ('delete', old.id, old.slug, old.title, old.summary, old.tags, old.kinds, old.body, old.address);
  INSERT INTO page_search (rowid, slug, title, summary, tags, kinds, body, address)
  VALUES (new.id, new.slug, new.title, new.summary, new.tags, new.kinds, new.body, new.address);
  INSERT INTO page_suggest (rowid, slug, title, summary, tags, kinds, body, address)
  VALUES (new.id, new.slug, new.title, new.summary, new.tags, new.kinds, new.body, new.address);
END;
