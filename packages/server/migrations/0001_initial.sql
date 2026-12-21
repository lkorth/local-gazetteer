-- Migration 0001: pages, revisions, users, links and the audit log.
-- Never edit a migration after it is merged. Add a new numbered file instead.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  -- Compared without case, so one address cannot create two accounts.
  email TEXT UNIQUE COLLATE NOCASE,
  trust_level TEXT NOT NULL DEFAULT 'new' CHECK (trust_level IN ('new', 'trusted', 'moderator', 'admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  -- Region code at signup (for example "US-XX"). Never the IP address.
  signup_region TEXT,
  created_at TEXT NOT NULL
);

-- The account that owns imported and seeded content.
INSERT INTO users (id, display_name, trust_level, created_at)
VALUES ('system', 'System', 'admin', '1970-01-01T00:00:00.000Z');

-- The current published state of each page. Derived from its current revision.
CREATE TABLE pages (
  slug TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  type TEXT NOT NULL,
  place_type TEXT,
  area TEXT,
  lat REAL,
  lng REAL,
  summary TEXT,
  current_revision_id TEXT NOT NULL REFERENCES revisions (id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX pages_area ON pages (area);
CREATE INDEX pages_place_type ON pages (place_type);

-- Every edit ever made. Append-only: rows are never deleted and their content never changes.
CREATE TABLE revisions (
  id TEXT PRIMARY KEY,
  page_slug TEXT NOT NULL,
  parent_revision_id TEXT REFERENCES revisions (id),
  author_id TEXT NOT NULL REFERENCES users (id),
  source TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('published', 'pending', 'rejected', 'reverted')),
  created_at TEXT NOT NULL,
  -- When the revision went live. Differs from created_at when a moderator approves it later.
  published_at TEXT
);

CREATE INDEX revisions_page ON revisions (page_slug, created_at);
CREATE INDEX revisions_recent ON revisions (status, published_at);
CREATE INDEX revisions_author ON revisions (author_id, status);

-- At most one live revision follows any revision. Two edits that started from the same
-- revision cannot both publish: the second fails, and its whole batch rolls back.
CREATE UNIQUE INDEX revisions_one_child ON revisions (parent_revision_id)
WHERE status IN ('published', 'reverted');

CREATE TRIGGER revisions_no_delete BEFORE DELETE ON revisions
BEGIN
  SELECT RAISE(ABORT, 'revisions are append-only');
END;

CREATE TRIGGER revisions_content_immutable
BEFORE UPDATE OF id, page_slug, parent_revision_id, author_id, source, summary, created_at ON revisions
BEGIN
  SELECT RAISE(ABORT, 'revision content is immutable');
END;

-- Outgoing links of each page's current revision. to_slug can name a page that does not exist yet.
CREATE TABLE page_links (
  from_slug TEXT NOT NULL,
  to_slug TEXT NOT NULL,
  PRIMARY KEY (from_slug, to_slug)
);

CREATE INDEX page_links_to ON page_links (to_slug);

CREATE TABLE page_tags (
  page_slug TEXT NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (page_slug, tag)
);

CREATE INDEX page_tags_tag ON page_tags (tag);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL REFERENCES users (id),
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  ip_region TEXT,
  created_at TEXT NOT NULL
);
