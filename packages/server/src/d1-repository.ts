import type {
  HiddenRevision,
  NewRevision,
  PageFilter,
  PageLink,
  PageRecord,
  PageReferences,
  PageRepository,
  PageSummary,
  PageType,
  PublishRenders,
  RecentChange,
  Review,
  RevisionRecord,
  RevisionStatus,
  RevisionSummary,
  StoredRevision,
  TrustLevel,
} from '@local-gazetteer/core';
import {
  HiddenVersionError,
  ProtectedPageError,
  OtherVersionError,
  ReviewRefusedError,
  RevisionConflictError,
  SNIPPET_MARK_END,
  SNIPPET_MARK_START,
  StalePlanError,
  mainPhotoOf,
  placeTypeSlugs,
  plainText,
  splitFrontmatter,
  tagNameFromSlug,
} from '@local-gazetteer/core';
import type { SearchFilter, SearchResult, SitemapContent } from '@local-gazetteer/core';
import { closeAnsweredStatements } from './answering-edits.js';
import {
  D1RenderQueue,
  isStalePlan,
  requireSiteVersion,
  siteVersionStatement,
  versionIn,
} from './render-queue.js';
import { kindNamesOf, tagNamesOf } from './vocabulary-repository.js';

/**
 * Limits of one batch when the search index is filled again: pages, and characters of page
 * text. The text limit keeps a batch of long pages within D1's request size.
 */
const SEARCH_BATCH_PAGES = 50;
const SEARCH_BATCH_CHARACTERS = 1_000_000;

/**
 * SQL for the address of a page in its search row: the street, and the locality if the page names
 * one. Migration 0019 fills existing rows with the same expression. It leaves out the characters
 * that mark matches in results.
 */
const addressTextOf = (page: string) => `COALESCE((SELECT replace(replace(
    address_street || COALESCE(', ' || address_locality, ''), char(57344), ''), char(57345), '')
  FROM pages WHERE slug = ${page}), '')`;

/**
 * Writes the search row of a page, or replaces it, but only while the revision is the page's
 * current one. A rebuild can then run beside publishes: older text never replaces newer.
 */
const UPSERT_SEARCH_DOCUMENT = `INSERT INTO search_documents (slug, revision_id, title, summary, tags, kinds, body, address)
  SELECT ?1, ?2, ?3, ?4, ${tagNamesOf('?1')}, ${kindNamesOf('?1')}, ?5, ${addressTextOf('?1')}
  WHERE (SELECT current_revision_id FROM pages WHERE slug = ?1) = ?2
  ON CONFLICT (slug) DO UPDATE SET revision_id = excluded.revision_id, title = excluded.title,
    summary = excluded.summary, tags = excluded.tags, kinds = excluded.kinds, body = excluded.body,
    address = excluded.address`;

/**
 * The two full-text indexes of migration 0019. `words` stems words, for the search page.
 * `typing` keeps words as written, so the start of a word matches it: for suggestions.
 */
export type SearchIndex = 'words' | 'typing';

const SEARCH_TABLES: Record<SearchIndex, string> = {
  words: 'page_search',
  typing: 'page_suggest',
};

/** D1 limits bound parameters per statement. Stay well under it. */
const MAX_PARAMS = 90;

interface PageRow {
  slug: string;
  title: string;
  type: string;
  /** Left out of search results. */
  place_type?: string | null;
  other_place_types?: string;
  event_categories?: string;
  former: number;
  area: string | null;
  lat: number | null;
  lng: number | null;
  address_street: string | null;
  address_locality: string | null;
  address_postal_code: string | null;
  summary: string | null;
  current_revision_id: string;
  created_at: string;
  updated_at: string;
  /** Left out of search results. */
  tags?: string | null;
}

interface SearchRow {
  snippet: string | null;
  address: string | null;
  /** Null, or missing if the search didn't ask for photos. The other three come with it. */
  photo_id?: string | null;
  photo_width: number;
  photo_height: number;
  photo_widths: string;
}

interface RevisionRow {
  id: string;
  page_slug: string;
  parent_revision_id: string | null;
  author_id: string;
  /** Null for a hidden version, like the summary. */
  source: string | null;
  summary: string | null;
  status: string;
  created_at: string;
  question_ids: string;
  combines: string | null;
  combined_as: string | null;
}

export interface RevisionSummaryRow {
  id: string;
  page_slug: string;
  parent_revision_id: string | null;
  author_id: string;
  display_name: string;
  summary: string | null;
  status: string;
  replaced: number;
  combines: string | null;
  combined_as: string | null;
  hidden: number;
  created_at: string;
  published_at: string | null;
}

/**
 * Leaves out the description pages of retired entries: readers cannot reach them, so a list
 * must not link to them. For a query on `pages p`.
 */
export const REACHABLE = `NOT (p.type = 'description' AND EXISTS (SELECT 1 FROM vocabulary v
  WHERE v.path || '/' || v.slug = p.slug AND v.status = 'retired'))`;

/**
 * True if the author of `r` sent a newer version of it: a later edit of the same page that nobody
 * rejected. The `rowid` says which one is later, because the clocks of two Workers can differ. Rows
 * are never deleted, so a later one always has a higher number. The query names every other status,
 * because SQLite can look those up in an index. For a query on `revisions r`.
 */
const hasNewerVersion = (r: string) => `EXISTS (SELECT 1 FROM revisions newer
  WHERE newer.page_slug = ${r}.page_slug AND newer.author_id = ${r}.author_id
    AND newer.status IN ('pending', 'published', 'reverted') AND newer.rowid > ${r}.rowid)`;
const HAS_NEWER_VERSION = hasNewerVersion('r');

/** An edit that waits although its author sent a newer version (decision 0008). */
export const REPLACED = `(r.status = 'pending' AND ${HAS_NEWER_VERSION})`;

/** An edit that a reviewer has to decide about. */
export const WAITING = `(r.status = 'pending' AND NOT ${HAS_NEWER_VERSION})`;

/**
 * For a query on an edit `newest` that waits: the versions `r` that it replaced. A version from
 * before a published one was replaced by that one.
 */
export const REPLACED_BY_NEWEST = `r.page_slug = newest.page_slug AND r.author_id = newest.author_id
  AND r.rowid < newest.rowid AND r.status = 'pending'
  AND NOT EXISTS (SELECT 1 FROM revisions live WHERE live.page_slug = r.page_slug
    AND live.author_id = r.author_id AND live.rowid > r.rowid AND live.rowid < newest.rowid
    AND live.status = 'published')`;

/** For the same query: nobody sent a newer version of `newest`. */
export const NEWEST_WAITS = `newest.status = 'pending' AND NOT ${hasNewerVersion('newest')}`;

/**
 * The words of a version, or null if a moderator hid them (decision 0031). Every query that gives out a
 * source or a summary uses this, unless it reads only current versions, which nobody can hide.
 */
export const visible = (column: 'source' | 'summary') => `IIF(r.hidden = 1, NULL, r.${column})`;

/** The version in which the edit `r` went live together with newer changes (decision 0035). */
export const COMBINED_AS = '(SELECT live.id FROM revisions live WHERE live.combines = r.id)';

const summariesWith = (replaced: string) => `SELECT r.id, r.page_slug, r.parent_revision_id,
  r.author_id, u.display_name, ${visible('summary')} AS summary, r.hidden, r.status,
  ${replaced} AS replaced, r.combines, ${COMBINED_AS} AS combined_as, r.created_at, r.published_at
  FROM revisions r JOIN users u ON u.id = r.author_id`;

/** Complete rows for `toRevisionSummary`. For a query that goes on with a condition on `r`. */
export const REVISION_SUMMARY_SELECT = summariesWith(REPLACED);

/** For a query with `WAITING`, which leaves out the replaced ones. */
const WAITING_SUMMARY_SELECT = summariesWith('0');

/** Leaves out the edits that only moderators and admins decide about. For a query on `revisions r`. */
const OPEN_TO_TRUSTED = 'r.page_slug NOT IN (SELECT slug FROM protected_pages)';

/** Which of the edits that wait a list or a count has. */
export interface PendingFilter {
  /** True to leave out the edits of protected pages, for a reviewer who can't decide about them. */
  withoutProtected: boolean;
}

const PAGE_FIELDS = `p.slug, p.title, p.type, p.former, p.area, p.lat, p.lng, p.summary,
  p.address_street, p.address_locality, p.address_postal_code,
  p.current_revision_id, p.created_at, p.updated_at`;

const PAGE_COLUMNS = `${PAGE_FIELDS},
  (SELECT place_type FROM page_place_types t WHERE t.page_slug = p.slug AND t.is_primary = 1) AS place_type,
  (SELECT json_group_array(place_type) FROM (SELECT place_type FROM page_place_types t
    WHERE t.page_slug = p.slug AND t.is_primary = 0 ORDER BY place_type)) AS other_place_types,
  (SELECT json_group_array(category) FROM (SELECT category FROM page_event_categories t
    WHERE t.page_slug = p.slug ORDER BY category)) AS event_categories,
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

  async getRevision(id: string): Promise<StoredRevision | null> {
    const row = await this.db
      .prepare(
        `SELECT r.id, r.page_slug, r.parent_revision_id, r.author_id, ${visible('source')} AS source,
           ${visible('summary')} AS summary, r.status, r.created_at, r.question_ids, r.combines,
           ${COMBINED_AS} AS combined_as
         FROM revisions r WHERE r.id = ?`,
      )
      .bind(id)
      .first<RevisionRow>();
    return row ? toRevisionRecord(row) : null;
  }

  async needsApproval(slug: string): Promise<boolean> {
    const row = await this.db
      .prepare('SELECT 1 FROM protected_pages WHERE slug = ?')
      .bind(slug)
      .first();
    return row !== null;
  }

  /**
   * What the sitemap needs of the pages: the wiki pages with their dates, at most `limit`, the
   * description pages, and which areas, place types, event categories and tags pages name. All of
   * it leaves out what readers can't reach.
   */
  async sitemapContent(limit: number): Promise<Omit<SitemapContent, 'photoIds' | 'questions'>> {
    const named = (column: string, table: string) =>
      this.db.prepare(
        `SELECT DISTINCT t.${column} AS value FROM ${table} t
         JOIN pages p ON p.slug = t.page_slug WHERE ${REACHABLE} ORDER BY value`,
      );
    const [pages, descriptions, areas, placeTypes, eventCategories, tags] = await this.db.batch<{
      slug: string;
      updated_at: string;
      value: string;
    }>([
      this.db
        .prepare(
          `SELECT slug, updated_at FROM pages WHERE type <> 'description' ORDER BY slug LIMIT ?`,
        )
        .bind(limit),
      this.db
        .prepare(
          `SELECT p.slug FROM pages p WHERE p.type = 'description' AND ${REACHABLE}
           ORDER BY p.slug LIMIT ?`,
        )
        .bind(limit),
      this.db.prepare(
        `SELECT DISTINCT p.area AS value FROM pages p
         WHERE p.area IS NOT NULL AND ${REACHABLE} ORDER BY value`,
      ),
      named('place_type', 'page_place_types'),
      named('category', 'page_event_categories'),
      named('tag', 'page_tags'),
    ]);
    const values = (result: typeof areas) => (result?.results ?? []).map((row) => row.value);
    return {
      pages: (pages?.results ?? []).map((row) => ({ slug: row.slug, updatedAt: row.updated_at })),
      descriptions: (descriptions?.results ?? []).map((row) => row.slug),
      areas: values(areas),
      placeTypes: values(placeTypes),
      eventCategories: values(eventCategories),
      tags: values(tags),
    };
  }

  async listPages(filter: PageFilter = {}): Promise<PageSummary[]> {
    const where: string[] = [REACHABLE];
    const params: string[] = [];
    if (filter.area !== undefined) {
      where.push('p.area = ?');
      params.push(filter.area);
    }
    if (filter.placeType !== undefined) {
      where.push(
        'EXISTS (SELECT 1 FROM page_place_types t WHERE t.page_slug = p.slug AND t.place_type = ?)',
      );
      params.push(filter.placeType);
    }
    if (filter.tag !== undefined) {
      where.push('EXISTS (SELECT 1 FROM page_tags t WHERE t.page_slug = p.slug AND t.tag = ?)');
      params.push(filter.tag);
    }
    const sql = `SELECT ${PAGE_COLUMNS} FROM pages p WHERE ${where.join(' AND ')} ORDER BY p.title`;
    const { results } = await this.db
      .prepare(sql)
      .bind(...params)
      .all<PageRow>();
    return results.map(toPageRecord);
  }

  async otherTitles(titles: ReadonlyMap<string, string>): Promise<string[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.slug FROM json_each(?) t JOIN pages p ON p.slug = t.key
         WHERE p.type = 'description' AND p.title <> t.value ORDER BY p.slug`,
      )
      .bind(JSON.stringify(Object.fromEntries(titles)))
      .all<{ slug: string }>();
    return results.map((r) => r.slug);
  }

  async recentChanges(limit: number): Promise<RecentChange[]> {
    const { results } = await this.db
      .prepare(
        `SELECT r.id, r.page_slug, p.title, ${visible('summary')} AS summary, u.display_name,
           r.published_at AS created_at
         FROM revisions r
         JOIN pages p ON p.slug = r.page_slug
         JOIN users u ON u.id = r.author_id
         WHERE r.status = 'published' AND ${REACHABLE}
         ORDER BY r.published_at DESC, r.id DESC
         LIMIT ?`,
      )
      .bind(limit)
      .all<{
        id: string;
        page_slug: string;
        title: string;
        summary: string | null;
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

  /** The number of pages that show each approved tag, by slug. An alias counts for its target. */
  async tagPageCounts(): Promise<Map<string, number>> {
    const { results } = await this.db
      .prepare(
        `SELECT shown.slug, COUNT(DISTINCT p.slug) AS pages FROM page_tags t
         JOIN pages p ON p.slug = t.page_slug
         JOIN vocabulary named ON named.kind = 'tag' AND named.slug = t.tag
         JOIN vocabulary shown ON shown.kind = 'tag' AND shown.status = 'active'
           AND shown.slug = COALESCE(named.replacement, named.slug)
         WHERE ${REACHABLE} GROUP BY shown.slug`,
      )
      .all<{ slug: string; pages: number }>();
    return new Map(results.map((r) => [r.slug, r.pages]));
  }

  async backlinks(slug: string): Promise<PageLink[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.slug, p.title FROM page_links l JOIN pages p ON p.slug = l.from_slug
         WHERE l.to_slug = ? AND ${REACHABLE} ORDER BY p.title, p.slug`,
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

  /**
   * The current texts of the pages that readers can open, by slug, in the order of `slugs` and with
   * at most `limit` characters in all. A page whose text doesn't fit anymore has null.
   */
  async currentSources(
    slugs: readonly string[],
    limit: number,
  ): Promise<Map<string, string | null>> {
    const select = <T>(column: string, wanted: readonly string[]) =>
      this.db
        .prepare(
          `SELECT p.slug, ${column} FROM pages p JOIN revisions r ON r.id = p.current_revision_id
           WHERE p.slug IN (SELECT value FROM json_each(?)) AND ${REACHABLE}`,
        )
        .bind(JSON.stringify(wanted))
        .all<T>();
    // The lengths come first, so that the database sends no text that nobody reads.
    const { results: pages } = await select<{ slug: string; length: number }>(
      'length(r.source) AS length',
      slugs,
    );
    const lengths = new Map(pages.map(({ slug, length }) => [slug, length]));
    let room = limit;
    const fitting = slugs.filter((slug) => {
      const length = lengths.get(slug);
      if (length === undefined || length > room) return false;
      room -= length;
      return true;
    });
    const { results: texts } = await select<{ slug: string; source: string | null }>(
      `${visible('source')} AS source`,
      fitting,
    );
    const sources = new Map(texts.map(({ slug, source }) => [slug, source]));
    return new Map(
      slugs.filter((slug) => lengths.has(slug)).map((slug) => [slug, sources.get(slug) ?? null]),
    );
  }

  /**
   * The titles of pages that readers can open, at most `limit`, for a look at names that are close.
   * With `starts`, only pages whose slug starts with one of them.
   */
  async pageTitles(limit: number, starts?: readonly string[]): Promise<PageLink[]> {
    const select = (from: string) =>
      this.db.prepare(
        `SELECT DISTINCT p.slug, p.title FROM ${from} WHERE ${REACHABLE} ORDER BY p.slug LIMIT ?`,
      );
    const statement = starts
      ? // No slug has a character after "z", and "{" is the next one. CROSS JOIN makes SQLite look up
        // each start in the index, and not each page in the list of starts.
        select(
          "json_each(?) s CROSS JOIN pages p ON p.slug >= s.value AND p.slug < s.value || '{'",
        ).bind(JSON.stringify(starts), limit)
      : select('pages p').bind(limit);
    const { results } = await statement.all<PageLink>();
    return results;
  }

  async insertRevision(revision: NewRevision, knownEdit?: string | null): Promise<void> {
    const { meta } = await this.revisionStatement(revision, knownEdit)
      .run()
      .catch((error: unknown) => {
        throw asHiddenVersion(error, revision);
      });
    if (!meta.changes) throw new OtherVersionError(revision.slug);
  }

  async publishRevision(
    revision: NewRevision,
    page: PageRecord,
    references: PageReferences,
    renders?: PublishRenders,
  ): Promise<number> {
    return this.publish([this.revisionStatement(revision)], revision, page, references, renders);
  }

  async publishPendingRevision(
    revision: RevisionRecord,
    review: Review,
    page: PageRecord,
    references: PageReferences,
    renders?: PublishRenders,
  ): Promise<number> {
    // No status condition in the WHERE clause on purpose. If the revision is no longer
    // pending, the revisions_publish_only_pending trigger fails the batch. If another edit
    // to the page went live first, the revisions_one_child index fails it. Either way the
    // whole batch rolls back.
    const approve = this.db
      .prepare(`UPDATE revisions SET status = 'published', published_at = ? WHERE id = ?`)
      .bind(review.at, revision.id);
    const audit = this.reviewStatement(revision.id, 'revision.approve', review);
    const first = revision.combines ? [this.combinedStatement(revision, revision.combines)] : [];
    return this.publish([...first, audit, approve], revision, page, references, renders);
  }

  async siteVersion(): Promise<number> {
    return versionIn(await siteVersionStatement(this.db).all());
  }

  async raiseSiteVersion(version: number): Promise<number> {
    const results = await this.db.batch([
      this.db.prepare('UPDATE site_version SET version = MAX(version, ?) + 1').bind(version),
      // No render that runs now can finish a page any more, so none of them holds one either.
      // A first attempt that is lost this way doesn't count.
      this.db.prepare(
        `UPDATE render_queue SET version = (SELECT version FROM site_version),
           retry_at = IIF(attempts <= 1, 0, retry_at), attempts = IIF(attempts <= 1, 0, attempts)`,
      ),
      siteVersionStatement(this.db),
    ]);
    return versionIn(results.at(-1));
  }

  /**
   * Runs `first`, which stores or approves the revision, then makes `page` the current
   * state and queues `renders`, in one transaction. Returns its site version.
   */
  private async publish(
    first: readonly D1PreparedStatement[],
    revision: NewRevision,
    page: PageRecord,
    references: PageReferences,
    renders?: PublishRenders,
  ): Promise<number> {
    const queue = new D1RenderQueue(this.db);
    const values = [
      page.title,
      page.type,
      page.former ? 1 : 0,
      page.area ?? null,
      page.location?.lat ?? null,
      page.location?.lng ?? null,
      page.address?.street ?? null,
      page.address?.locality ?? null,
      page.address?.postalCode ?? null,
      page.summary ?? null,
      page.currentRevisionId,
      page.updatedAt,
    ];
    // A new page is a plain INSERT, so a second concurrent creation hits the primary key.
    // An edit is guarded by the revisions_one_child index (see the migration).
    const upsertPage = revision.parentRevisionId
      ? this.db
          .prepare(
            `UPDATE pages SET title = ?, type = ?, former = ?, area = ?, lat = ?, lng = ?,
               address_street = ?, address_locality = ?, address_postal_code = ?,
               summary = ?, current_revision_id = ?, updated_at = ?
             WHERE slug = ? AND current_revision_id = ?`,
          )
          .bind(...values, page.slug, revision.parentRevisionId)
      : this.db
          .prepare(
            `INSERT INTO pages (title, type, former, area, lat, lng,
               address_street, address_locality, address_postal_code, summary,
               current_revision_id, updated_at, slug, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(...values, page.slug, page.createdAt);
    const statements = [
      ...(renders ? [requireSiteVersion(this.db, renders.plannedAt)] : []),
      ...first,
      upsertPage,
      // Links, photos and vocabulary entries are derived from the current revision, so they are
      // replaced, not appended.
      this.db.prepare('DELETE FROM page_links WHERE from_slug = ?').bind(page.slug),
      this.db.prepare('DELETE FROM page_photos WHERE page_slug = ?').bind(page.slug),
      this.db.prepare('DELETE FROM page_place_types WHERE page_slug = ?').bind(page.slug),
      this.db.prepare('DELETE FROM page_event_categories WHERE page_slug = ?').bind(page.slug),
      this.db.prepare('DELETE FROM page_tags WHERE page_slug = ?').bind(page.slug),
      ...references.links.map((to) =>
        this.db
          .prepare('INSERT INTO page_links (from_slug, to_slug) VALUES (?, ?)')
          .bind(page.slug, to),
      ),
      ...(references.photos.length
        ? [
            this.db
              .prepare(
                `INSERT INTO page_photos (page_slug, photo_id, is_main)
                 SELECT ?1, id, id IS ?3 FROM photos WHERE id IN (SELECT value FROM json_each(?2))`,
              )
              .bind(page.slug, JSON.stringify(references.photos), references.mainPhoto ?? null),
          ]
        : []),
      ...placeTypeSlugs(page).map((slug) =>
        this.db
          .prepare(
            'INSERT INTO page_place_types (page_slug, place_type, is_primary) VALUES (?, ?, ?)',
          )
          .bind(page.slug, slug, slug === page.placeType ? 1 : 0),
      ),
      ...(page.eventCategories ?? []).map((category) =>
        this.db
          .prepare('INSERT INTO page_event_categories (page_slug, category) VALUES (?, ?)')
          .bind(page.slug, category),
      ),
      ...page.tags.map((tag) =>
        this.db
          .prepare('INSERT INTO page_tags (page_slug, tag) VALUES (?, ?)')
          .bind(page.slug, tag),
      ),
      // A tag nobody used before waits for a moderator. The slug of any other tag exists,
      // whatever its status, so nothing changes for it.
      this.db
        .prepare(
          `INSERT INTO vocabulary (kind, slug, name, position, status, created_at, updated_at)
           SELECT 'tag', value ->> 'slug', value ->> 'name',
             (SELECT COALESCE(MAX(position), -1) + 1 FROM vocabulary WHERE kind = 'tag') + key,
             'proposed', ?2, ?2
           FROM json_each(?1) WHERE true ON CONFLICT DO NOTHING`,
        )
        .bind(
          JSON.stringify(page.tags.map((slug) => ({ slug, name: tagNameFromSlug(slug) }))),
          page.updatedAt,
        ),
      // After the tags and the page row, which it reads. The page row makes this revision the
      // current one.
      this.searchRow(page, revision.id, revision.source),
      ...closeAnsweredStatements(this.db, revision, page.updatedAt),
      ...(renders
        ? [
            queue.addStatement(renders.targets, renders.heldUntil),
            queue.addStatement(renders.later),
          ]
        : []),
      siteVersionStatement(this.db),
    ];
    try {
      // D1 runs a batch as one transaction: if any statement fails, none of them apply.
      return versionIn((await this.db.batch(statements)).at(-1));
    } catch (error) {
      if (isStalePlan(error)) throw new StalePlanError({ cause: error });
      // From the trigger `revisions_respect_protection`.
      if (String(error).includes('changes to this page need approval'))
        throw new ProtectedPageError(page.slug, { cause: error });
      if (isRefusedReview(error)) throw new ReviewRefusedError({ cause: error });
      if (/UNIQUE constraint failed|PRIMARY KEY|only a pending revision/i.test(String(error))) {
        throw new RevisionConflictError(page.slug);
      }
      throw asHiddenVersion(error, revision);
    }
  }

  /**
   * Pages that match an FTS5 expression from `searchMatchExpression`, best first. A page
   * whose title is exactly the query comes first. Then the title counts most, then the
   * tags, the kinds (place types and event categories) and the summary, then the address, then
   * the body. The address counts little, so that the page about a street stays above the places
   * on it. With no words for the snippet, the database reads neither bodies nor addresses.
   * `photos` adds the main photo of each result, if it's public at this moment.
   */
  async search(
    match: string,
    query: string,
    filter: SearchFilter,
    limit: number,
    {
      index = 'words',
      snippetWords = 24,
      photos = false,
    }: { index?: SearchIndex; snippetWords?: number; photos?: boolean } = {},
  ): Promise<SearchResult[]> {
    // A name from SEARCH_TABLES, never from the request: FTS5 needs the table name itself.
    const table = SEARCH_TABLES[index];
    const where = [`${table} MATCH ?`, REACHABLE];
    const params: (string | number)[] = snippetWords
      ? [
          SNIPPET_MARK_START,
          SNIPPET_MARK_END,
          snippetWords,
          SNIPPET_MARK_START,
          SNIPPET_MARK_END,
          query,
          match,
        ]
      : [query, match];
    if (filter.type !== undefined) {
      where.push('p.type = ?');
      params.push(filter.type);
    }
    if (filter.area !== undefined) {
      // Pages keep the name of a retired area, and count under its replacement.
      where.push(`(p.area = ? OR p.area IN
        (SELECT slug FROM vocabulary WHERE kind = 'area' AND replacement = ?))`);
      params.push(filter.area, filter.area);
    }
    // No place types, event categories or tags: their subqueries would run for every match before the
    // limit applies, and no result shows them.
    const matches = `SELECT ${PAGE_FIELDS},
           ${snippetWords ? `snippet(${table}, 5, ?, ?, '…', ?)` : "''"} AS snippet,
           ${snippetWords ? `highlight(${table}, 6, ?, ?)` : "''"} AS address,
           lower(p.title) = lower(?) AS is_exact,
           bm25(${table}, 0, 10, 4, 6, 5, 1, 2) AS score
         FROM ${table}
         JOIN search_documents d ON d.id = ${table}.rowid
         JOIN pages p ON p.slug = d.slug
         WHERE ${where.join(' AND ')}
         ORDER BY is_exact DESC, score, p.title
         LIMIT ?`;
    // The photos join after the limit, so they are looked up for the results only.
    const { results } = await this.db
      .prepare(
        photos
          ? `SELECT r.*, ph.id AS photo_id, ph.width AS photo_width, ph.height AS photo_height,
               ph.widths AS photo_widths
             FROM (${matches}) r
             LEFT JOIN page_photos t ON t.page_slug = r.slug AND t.is_main = 1
             LEFT JOIN photos ph ON ph.id = t.photo_id AND ph.status = 'published'
             ORDER BY r.is_exact DESC, r.score, r.title`
          : matches,
      )
      .bind(...params, limit)
      .all<PageRow & SearchRow>();
    return results.map((row) => ({
      page: toPageRecord(row),
      snippet: row.snippet ?? '',
      ...(row.address?.includes(SNIPPET_MARK_START) ? { address: row.address } : {}),
      ...(row.photo_id
        ? {
            photo: {
              id: row.photo_id,
              width: row.photo_width,
              height: row.photo_height,
              widths: JSON.parse(row.photo_widths) as number[],
            },
          }
        : {}),
    }));
  }

  /**
   * Writes the search rows of the next pages again, those whose slugs come after `after`, and
   * returns the last slug, or null if no more pages come. It also marks the main photo of each page
   * in `page_photos`, which migration 0022 could not do. The last call removes rows of pages that
   * no longer exist. Search keeps working meanwhile: each row is replaced in place. A publish can
   * run at the same time: a row is written only if its revision is still the page's current one, so
   * older text never replaces a newer publish.
   */
  async rebuildSearchIndex(after = ''): Promise<string | null> {
    const { results } = await this.db
      .prepare(
        `SELECT ${PAGE_COLUMNS}, r.source FROM pages p JOIN revisions r ON r.id = p.current_revision_id
         WHERE p.slug > ? ORDER BY p.slug LIMIT ?`,
      )
      .bind(after, SEARCH_BATCH_PAGES)
      .all<PageRow & { source: string }>();
    const part: D1PreparedStatement[] = [];
    let characters = 0;
    let done = 0;
    while (done < results.length && characters < SEARCH_BATCH_CHARACTERS) {
      const row = results[done++] as (typeof results)[number];
      part.push(
        this.searchRow(toPageRecord(row), row.current_revision_id, row.source),
        ...this.markMainPhoto(row.slug, row.current_revision_id, mainPhotoOf(row.source)),
      );
      characters += row.source.length;
    }
    const hasMore = done < results.length || results.length === SEARCH_BATCH_PAGES;
    if (!hasMore)
      part.push(
        this.db.prepare('DELETE FROM search_documents WHERE slug NOT IN (SELECT slug FROM pages)'),
      );
    await this.db.batch(part);
    return hasMore ? (results[done - 1]?.slug ?? null) : null;
  }

  /**
   * Marks the main photo that a revision names, if the revision is still the current one. The old
   * mark goes first, because a page can have only one at any moment.
   */
  private markMainPhoto(slug: string, revisionId: string, photoId: string | null) {
    const isCurrent = '(SELECT current_revision_id FROM pages WHERE slug = ?1) = ?3';
    return [
      `UPDATE page_photos SET is_main = 0
       WHERE page_slug = ?1 AND is_main = 1 AND photo_id IS NOT ?2 AND ${isCurrent}`,
      `UPDATE page_photos SET is_main = 1
       WHERE page_slug = ?1 AND is_main = 0 AND photo_id = ?2 AND ${isCurrent}`,
    ].map((sql) => this.db.prepare(sql).bind(slug, photoId, revisionId));
  }

  /** Writes the search row of a page from one of its revisions (`UPSERT_SEARCH_DOCUMENT`). */
  private searchRow(page: PageRecord, revisionId: string, source: string): D1PreparedStatement {
    const body = plainText(splitFrontmatter(source)?.body ?? source);
    return this.db.prepare(UPSERT_SEARCH_DOCUMENT).bind(
      page.slug,
      revisionId,
      page.title,
      page.summary ?? '',
      // The names of tags and kinds come from the tables of the page and the vocabulary, and the
      // address from the row of the page.
      body,
    );
  }

  /** Every revision of a page, newest first, whatever its status. */
  async pageHistory(slug: string, limit: number): Promise<RevisionSummary[]> {
    const { results } = await this.db
      .prepare(
        `${REVISION_SUMMARY_SELECT} WHERE r.page_slug = ?
         ORDER BY r.created_at DESC, r.id DESC LIMIT ?`,
      )
      .bind(slug, limit)
      .all<RevisionSummaryRow>();
    return results.map(toRevisionSummary);
  }

  /** The edits of a page that wait for review, newest first. There is at most one per author. */
  async waitingRevisions(slug: string): Promise<RevisionSummary[]> {
    const { results } = await this.db
      .prepare(
        `${WAITING_SUMMARY_SELECT} WHERE r.page_slug = ? AND ${WAITING} ORDER BY r.rowid DESC`,
      )
      .bind(slug)
      .all<RevisionSummaryRow>();
    return results.map(toRevisionSummary);
  }

  /** The versions of an edit that its author sent before it and that nobody reviewed, newest first. */
  async replacedBy(revisionId: string): Promise<RevisionSummary[]> {
    const { results } = await this.db
      .prepare(
        `${summariesWith('1')} JOIN revisions newest ON newest.id = ?
         WHERE ${REPLACED_BY_NEWEST} ORDER BY r.rowid DESC`,
      )
      .bind(revisionId)
      .all<RevisionSummaryRow>();
    return results.map(toRevisionSummary);
  }

  async getRevisionSummary(id: string): Promise<RevisionSummary | null> {
    const row = await this.db
      .prepare(`${REVISION_SUMMARY_SELECT} WHERE r.id = ?`)
      .bind(id)
      .first<RevisionSummaryRow>();
    return row ? toRevisionSummary(row) : null;
  }

  /** The edits that a reviewer has to decide about, oldest first. */
  async pendingRevisions(
    limit: number,
    { withoutProtected }: PendingFilter,
  ): Promise<RevisionSummary[]> {
    const { results } = await this.db
      .prepare(
        `${WAITING_SUMMARY_SELECT} WHERE ${WAITING}
         ${withoutProtected ? `AND ${OPEN_TO_TRUSTED}` : ''} ORDER BY r.created_at, r.id LIMIT ?`,
      )
      .bind(limit)
      .all<RevisionSummaryRow>();
    return results.map(toRevisionSummary);
  }

  /** How many edits a reviewer has to decide about. */
  async countPendingRevisions({ withoutProtected }: PendingFilter): Promise<number> {
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM revisions r WHERE ${WAITING}
         ${withoutProtected ? `AND ${OPEN_TO_TRUSTED}` : ''}`,
      )
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  /**
   * Marks a pending revision rejected, with the versions that it replaced, because the last of
   * them would come back to the queue. Each one gets a row in the audit log. Returns
   * false, with nothing written, if the revision was not pending. Throws `ReviewRefusedError` like
   * `publishPendingRevision`.
   */
  async rejectRevision(id: string, review: Review): Promise<boolean> {
    try {
      const [audited] = await this.db.batch([
        this.reviewStatement(id, 'revision.reject', review),
        this.db
          .prepare(
            `INSERT INTO audit_log (id, action, target, ip_region, created_at, actor_id)
             SELECT lower(hex(randomblob(16))), 'revision.reject', r.id, ?2, ?3, ?4
             FROM revisions newest JOIN revisions r ON ${REPLACED_BY_NEWEST}
             WHERE newest.id = ?1 AND newest.status = 'pending'`,
          )
          .bind(id, review.region, review.at, review.reviewerId),
        this.db
          .prepare(
            `UPDATE revisions SET status = 'rejected' WHERE id IN (
               SELECT r.id FROM revisions newest JOIN revisions r ON ${REPLACED_BY_NEWEST}
               WHERE newest.id = ?1 AND newest.status = 'pending')`,
          )
          .bind(id),
        this.db
          .prepare("UPDATE revisions SET status = 'rejected' WHERE id = ? AND status = 'pending'")
          .bind(id),
      ]);
      return audited?.meta.changes === 1;
    } catch (error) {
      if (isRefusedReview(error)) throw new ReviewRefusedError({ cause: error });
      throw error;
    }
  }

  /**
   * Writes the audit row of a review, if the revision still waits. The actor is NULL if the
   * account may not decide about this edit any more, because its role changed, someone protected
   * the page, or the author sent a newer version. The table refuses that, so the whole batch fails
   * (`isRefusedReview`). The roles are those of `canReviewPage` in core.
   */
  private reviewStatement(
    revisionId: string,
    action: 'revision.approve' | 'revision.reject',
    review: Review,
  ): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO audit_log (id, action, target, ip_region, created_at, actor_id)
         SELECT ?1, ?2, r.id, ?3, ?4,
           (SELECT u.id FROM users u WHERE u.id = ?5 AND u.status = 'active' AND (
             u.trust_level IN ('moderator', 'admin')
             OR (u.trust_level = 'trusted' AND ${OPEN_TO_TRUSTED})
           ) AND NOT ${REPLACED})
         FROM revisions r WHERE r.id = ?6 AND r.status = 'pending'`,
      )
      .bind(review.id, action, review.region, review.at, review.reviewerId, revisionId);
  }

  /**
   * Stores the version in which the edit `combines` goes live. It waits for review until the approval in
   * the same transaction. The author is NULL if that edit doesn't wait any more, for example because
   * another reviewer was first. A trigger refuses that, so the whole batch fails (`isRefusedReview`).
   */
  private combinedStatement(revision: RevisionRecord, combines: string): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO revisions (id, page_slug, parent_revision_id, author_id, source, summary, status, created_at, question_ids, combines)
         VALUES (?1, ?2, ?3, (SELECT r.author_id FROM revisions r WHERE r.id = ?8 AND ${WAITING}),
           ?4, ?5, 'pending', ?6, ?7, ?8)`,
      )
      .bind(
        revision.id,
        revision.slug,
        revision.parentRevisionId,
        revision.source,
        revision.summary,
        revision.createdAt,
        JSON.stringify(revision.questionIds ?? []),
        combines,
      );
  }

  /**
   * With `knownEdit`, it stores nothing if another edit of the page by the same author waits. The source
   * is NULL if someone hid the version that this one restores. The table refuses that, so the whole
   * batch fails (`asHiddenVersion`).
   */
  private revisionStatement(revision: NewRevision, knownEdit?: string | null): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO revisions (id, page_slug, parent_revision_id, author_id, source, summary, status, created_at, published_at, question_ids)
         SELECT ?1, ?2, ?3, ?4,
           IIF((SELECT hidden FROM revisions WHERE id = ?13) = 1, NULL, ?5),
           ?6, ?7, ?8, ?9, ?10 WHERE ?11 OR NOT EXISTS (
           SELECT 1 FROM revisions r WHERE r.page_slug = ?2 AND r.author_id = ?4 AND ${WAITING}
             AND r.id IS NOT ?12)`,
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
        JSON.stringify(revision.questionIds ?? []),
        knownEdit === undefined ? 1 : 0,
        knownEdit ?? null,
        revision.restores ?? null,
      );
  }
}

/** The error to throw for one that came from storing `revision`. */
function asHiddenVersion(error: unknown, { restores }: NewRevision): unknown {
  return restores !== undefined && String(error).includes('revisions.source')
    ? new HiddenVersionError(restores, { cause: error })
    : error;
}

/**
 * True for the error of a batch whose `reviewStatement` found no reviewer, or whose `combinedStatement`
 * found no edit that waits.
 */
const isRefusedReview = (error: unknown) =>
  /audit_log\.actor_id|only an edit that waits can go live/.test(String(error));

export interface UserRecord {
  id: string;
  displayName: string;
  trustLevel: TrustLevel;
  createdAt: string;
  /** Fictional seed accounts have one, so a developer can sign in as them. */
  email?: string;
}

/** Creates or updates accounts for imports and seed data, except removed ones. Sign-up uses `D1AccountRepository`. */
export class D1UserRepository {
  constructor(private readonly db: D1Database) {}

  async upsert(user: UserRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO users (id, display_name, trust_level, created_at, email) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name,
           trust_level = excluded.trust_level, email = excluded.email
         WHERE removed_at IS NULL`,
      )
      .bind(user.id, user.displayName, user.trustLevel, user.createdAt, user.email ?? null)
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
  if (row.place_type) page.placeType = row.place_type;
  const others = JSON.parse(row.other_place_types ?? '[]') as string[];
  if (others.length) page.otherPlaceTypes = others;
  const categories = JSON.parse(row.event_categories ?? '[]') as string[];
  if (categories.length) page.eventCategories = categories;
  if (row.former) page.former = true;
  if (row.area !== null) page.area = row.area;
  if (row.lat !== null && row.lng !== null) page.location = { lat: row.lat, lng: row.lng };
  if (row.address_street !== null)
    page.address = {
      street: row.address_street,
      ...(row.address_locality !== null ? { locality: row.address_locality } : {}),
      ...(row.address_postal_code !== null ? { postalCode: row.address_postal_code } : {}),
    };
  if (row.summary !== null) page.summary = row.summary;
  return page;
}

export function toRevisionSummary(row: RevisionSummaryRow): RevisionSummary {
  return {
    id: row.id,
    slug: row.page_slug,
    parentRevisionId: row.parent_revision_id,
    authorId: row.author_id,
    authorName: row.display_name,
    summary: row.summary,
    status: row.status as RevisionStatus,
    replaced: row.replaced === 1,
    ...(row.combines !== null && { combines: row.combines }),
    ...(row.combined_as !== null && { combinedAs: row.combined_as }),
    hidden: row.hidden === 1,
    createdAt: row.created_at,
    publishedAt: row.published_at,
  };
}

function toRevisionRecord(row: RevisionRow): StoredRevision {
  const questionIds = JSON.parse(row.question_ids) as string[];
  const version: Omit<HiddenRevision, 'hidden'> = {
    id: row.id,
    slug: row.page_slug,
    parentRevisionId: row.parent_revision_id,
    authorId: row.author_id,
    status: row.status as RevisionStatus,
    createdAt: row.created_at,
    ...(questionIds.length ? { questionIds } : {}),
    ...(row.combines !== null && { combines: row.combines }),
    ...(row.combined_as !== null && { combinedAs: row.combined_as }),
  };
  return row.source === null || row.summary === null
    ? { ...version, hidden: true }
    : { ...version, source: row.source, summary: row.summary };
}
