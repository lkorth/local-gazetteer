import type {
  PageFilter,
  PageLink,
  PageRecord,
  PageRepository,
  PageSummary,
  PageType,
  RecentChange,
  RevisionRecord,
  RevisionStatus,
  TrustLevel,
} from '@local-gazetteer/core';
import { RevisionConflictError } from '@local-gazetteer/core';

/** D1 limits bound parameters per statement. Stay well under it. */
const MAX_PARAMS = 90;

interface PageRow {
  slug: string;
  title: string;
  type: string;
  place_type: string | null;
  area: string | null;
  lat: number | null;
  lng: number | null;
  summary: string | null;
  current_revision_id: string;
  created_at: string;
  updated_at: string;
  tags: string | null;
}

interface RevisionRow {
  id: string;
  page_slug: string;
  parent_revision_id: string | null;
  author_id: string;
  source: string;
  summary: string;
  status: string;
  created_at: string;
}

const PAGE_COLUMNS = `p.slug, p.title, p.type, p.place_type, p.area, p.lat, p.lng, p.summary,
  p.current_revision_id, p.created_at, p.updated_at,
  (SELECT json_group_array(tag) FROM (SELECT tag FROM page_tags t WHERE t.page_slug = p.slug ORDER BY tag)) AS tags`;

export class D1PageRepository implements PageRepository {
  constructor(private readonly db: D1Database) {}

  async getPage(slug: string): Promise<PageRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${PAGE_COLUMNS} FROM pages p WHERE p.slug = ?`)
      .bind(slug)
      .first<PageRow>();
    return row ? toPageRecord(row) : null;
  }

  async getRevision(id: string): Promise<RevisionRecord | null> {
    const row = await this.db
      .prepare('SELECT * FROM revisions WHERE id = ?')
      .bind(id)
      .first<RevisionRow>();
    return row ? toRevisionRecord(row) : null;
  }

  async listPages(filter: PageFilter = {}): Promise<PageSummary[]> {
    const where: string[] = [];
    const params: string[] = [];
    if (filter.area !== undefined) {
      where.push('p.area = ?');
      params.push(filter.area);
    }
    if (filter.placeType !== undefined) {
      where.push('p.place_type = ?');
      params.push(filter.placeType);
    }
    if (filter.tag !== undefined) {
      where.push('EXISTS (SELECT 1 FROM page_tags t WHERE t.page_slug = p.slug AND t.tag = ?)');
      params.push(filter.tag);
    }
    const sql = `SELECT ${PAGE_COLUMNS} FROM pages p ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY p.title`;
    const { results } = await this.db
      .prepare(sql)
      .bind(...params)
      .all<PageRow>();
    return results.map(toPageRecord);
  }

  async listTags(): Promise<string[]> {
    const { results } = await this.db
      .prepare('SELECT DISTINCT tag FROM page_tags ORDER BY tag')
      .all<{ tag: string }>();
    return results.map((r) => r.tag);
  }

  async recentChanges(limit: number): Promise<RecentChange[]> {
    const { results } = await this.db
      .prepare(
        `SELECT r.id, r.page_slug, p.title, r.summary, u.display_name, r.published_at AS created_at
         FROM revisions r
         JOIN pages p ON p.slug = r.page_slug
         JOIN users u ON u.id = r.author_id
         WHERE r.status = 'published'
         ORDER BY r.published_at DESC, r.id DESC
         LIMIT ?`,
      )
      .bind(limit)
      .all<{
        id: string;
        page_slug: string;
        title: string;
        summary: string;
        display_name: string;
        created_at: string;
      }>();
    return results.map((r) => ({
      revisionId: r.id,
      slug: r.page_slug,
      title: r.title,
      summary: r.summary,
      authorName: r.display_name,
      createdAt: r.created_at,
    }));
  }

  async backlinks(slug: string): Promise<PageLink[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.slug, p.title FROM page_links l JOIN pages p ON p.slug = l.from_slug
         WHERE l.to_slug = ? ORDER BY p.title, p.slug`,
      )
      .bind(slug)
      .all<PageLink>();
    return results;
  }

  async linkedFrom(slug: string): Promise<string[]> {
    const { results } = await this.db
      .prepare('SELECT from_slug FROM page_links WHERE to_slug = ? ORDER BY from_slug')
      .bind(slug)
      .all<{ from_slug: string }>();
    return results.map((r) => r.from_slug);
  }

  async linksOf(slug: string): Promise<string[]> {
    const { results } = await this.db
      .prepare('SELECT to_slug FROM page_links WHERE from_slug = ? ORDER BY to_slug')
      .bind(slug)
      .all<{ to_slug: string }>();
    return results.map((r) => r.to_slug);
  }

  async existingSlugs(slugs: readonly string[]): Promise<Set<string>> {
    const found = new Set<string>();
    for (let i = 0; i < slugs.length; i += MAX_PARAMS) {
      const chunk = slugs.slice(i, i + MAX_PARAMS);
      const { results } = await this.db
        .prepare(`SELECT slug FROM pages WHERE slug IN (${chunk.map(() => '?').join(', ')})`)
        .bind(...chunk)
        .all<{ slug: string }>();
      for (const r of results) found.add(r.slug);
    }
    return found;
  }

  async insertRevision(revision: RevisionRecord): Promise<void> {
    await this.revisionStatement(revision).run();
  }

  async publishRevision(
    revision: RevisionRecord,
    page: PageRecord,
    links: readonly string[],
  ): Promise<void> {
    const values = [
      page.title,
      page.type,
      page.placeType ?? null,
      page.area ?? null,
      page.location?.lat ?? null,
      page.location?.lng ?? null,
      page.summary ?? null,
      page.currentRevisionId,
      page.updatedAt,
    ];
    // A new page is a plain INSERT, so a second concurrent creation hits the primary key.
    // An edit is guarded by the revisions_one_child index (see the migration).
    const upsertPage = revision.parentRevisionId
      ? this.db
          .prepare(
            `UPDATE pages SET title = ?, type = ?, place_type = ?, area = ?, lat = ?, lng = ?,
               summary = ?, current_revision_id = ?, updated_at = ?
             WHERE slug = ? AND current_revision_id = ?`,
          )
          .bind(...values, page.slug, revision.parentRevisionId)
      : this.db
          .prepare(
            `INSERT INTO pages (title, type, place_type, area, lat, lng, summary,
               current_revision_id, updated_at, slug, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(...values, page.slug, page.createdAt);
    const statements = [
      this.revisionStatement(revision),
      upsertPage,
      // Links and tags are derived from the current revision, so they are replaced, not appended.
      this.db.prepare('DELETE FROM page_links WHERE from_slug = ?').bind(page.slug),
      this.db.prepare('DELETE FROM page_tags WHERE page_slug = ?').bind(page.slug),
      ...links.map((to) =>
        this.db
          .prepare('INSERT INTO page_links (from_slug, to_slug) VALUES (?, ?)')
          .bind(page.slug, to),
      ),
      ...page.tags.map((tag) =>
        this.db
          .prepare('INSERT INTO page_tags (page_slug, tag) VALUES (?, ?)')
          .bind(page.slug, tag),
      ),
    ];
    try {
      // D1 runs a batch as one transaction: if any statement fails, none of them apply.
      await this.db.batch(statements);
    } catch (error) {
      if (/UNIQUE constraint failed|PRIMARY KEY/i.test(String(error))) {
        throw new RevisionConflictError(page.slug);
      }
      throw error;
    }
  }

  private revisionStatement(revision: RevisionRecord): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO revisions (id, page_slug, parent_revision_id, author_id, source, summary, status, created_at, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        revision.id,
        revision.slug,
        revision.parentRevisionId,
        revision.authorId,
        revision.source,
        revision.summary,
        revision.status,
        revision.createdAt,
        revision.status === 'published' ? revision.createdAt : null,
      );
  }
}

export interface UserRecord {
  id: string;
  displayName: string;
  trustLevel: TrustLevel;
  createdAt: string;
}

/** Minimal user storage until accounts arrive in M2. */
export class D1UserRepository {
  constructor(private readonly db: D1Database) {}

  async upsert(user: UserRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO users (id, display_name, trust_level, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name, trust_level = excluded.trust_level`,
      )
      .bind(user.id, user.displayName, user.trustLevel, user.createdAt)
      .run();
  }
}

function toPageRecord(row: PageRow): PageRecord {
  const page: PageRecord = {
    slug: row.slug,
    title: row.title,
    type: row.type as PageType,
    tags: row.tags ? (JSON.parse(row.tags) as string[]) : [],
    currentRevisionId: row.current_revision_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (row.place_type !== null) page.placeType = row.place_type;
  if (row.area !== null) page.area = row.area;
  if (row.lat !== null && row.lng !== null) page.location = { lat: row.lat, lng: row.lng };
  if (row.summary !== null) page.summary = row.summary;
  return page;
}

function toRevisionRecord(row: RevisionRow): RevisionRecord {
  return {
    id: row.id,
    slug: row.page_slug,
    parentRevisionId: row.parent_revision_id,
    authorId: row.author_id,
    source: row.source,
    summary: row.summary,
    status: row.status as RevisionStatus,
    createdAt: row.created_at,
  };
}
