-- Migration 0004: full-text search.
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- One row per page, from its current published revision. Every publish replaces the row in
-- the same transaction as the page, so a pending or rejected edit never appears in search.
-- The table holds only derived data: `rebuildAll` fills it again from `pages` and
-- `revisions`, for example after an import into a database that lacks it.
-- `revision_id` names the revision the row came from, so a rebuild never overwrites a
-- newer publish with older text.
CREATE TABLE search_documents (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  revision_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  -- Tag slugs, separated by spaces.
  tags TEXT NOT NULL,
  body TEXT NOT NULL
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
  body,
  content = 'search_documents',
  content_rowid = 'id',
  prefix = '2 3',
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER search_documents_insert AFTER INSERT ON search_documents BEGIN
  INSERT INTO page_search (rowid, slug, title, summary, tags, body)
  VALUES (new.id, new.slug, new.title, new.summary, new.tags, new.body);
  INSERT INTO page_suggest (rowid, slug, title, summary, tags, body)
  VALUES (new.id, new.slug, new.title, new.summary, new.tags, new.body);
END;

CREATE TRIGGER search_documents_delete AFTER DELETE ON search_documents BEGIN
  INSERT INTO page_search (page_search, rowid, slug, title, summary, tags, body)
  VALUES ('delete', old.id, old.slug, old.title, old.summary, old.tags, old.body);
  INSERT INTO page_suggest (page_suggest, rowid, slug, title, summary, tags, body)
  VALUES ('delete', old.id, old.slug, old.title, old.summary, old.tags, old.body);
END;

CREATE TRIGGER search_documents_update AFTER UPDATE ON search_documents BEGIN
  INSERT INTO page_search (page_search, rowid, slug, title, summary, tags, body)
  VALUES ('delete', old.id, old.slug, old.title, old.summary, old.tags, old.body);
  INSERT INTO page_suggest (page_suggest, rowid, slug, title, summary, tags, body)
  VALUES ('delete', old.id, old.slug, old.title, old.summary, old.tags, old.body);
  INSERT INTO page_search (rowid, slug, title, summary, tags, body)
  VALUES (new.id, new.slug, new.title, new.summary, new.tags, new.body);
  INSERT INTO page_suggest (rowid, slug, title, summary, tags, body)
  VALUES (new.id, new.slug, new.title, new.summary, new.tags, new.body);
END;
