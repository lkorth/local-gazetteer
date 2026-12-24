import type { PageRecord, PageSummary, RevisionRecord, RevisionStatus } from './page.js';

/**
 * Storage interfaces. Core never does I/O itself: the server package implements these
 * with D1, R2 and the Cloudflare cache, and tests implement them in memory.
 */

export interface PageFilter {
  area?: string;
  /** Pages that name this place type, as their primary one or not. */
  placeType?: string;
  tag?: string;
}

export interface RecentChange {
  revisionId: string;
  slug: string;
  title: string;
  summary: string;
  authorName: string;
  createdAt: string;
}

/** A revision with its author's name, for history and review listings. */
export interface RevisionSummary {
  id: string;
  slug: string;
  parentRevisionId: string | null;
  authorId: string;
  authorName: string;
  summary: string;
  status: RevisionStatus;
  createdAt: string;
  publishedAt: string | null;
}

export interface PageLink {
  slug: string;
  title: string;
}

/**
 * The lists (`listPages`, `recentChanges`, `backlinks`) leave out the description page of a
 * retired entry, because readers cannot reach it. `getPage` still returns it.
 */
export interface PageRepository {
  getPage(slug: string): Promise<PageRecord | null>;
  getRevision(id: string): Promise<RevisionRecord | null>;
  listPages(filter?: PageFilter): Promise<PageSummary[]>;
  /**
   * Fills the search index again from the current revision of every page. Optional: a
   * repository without a search index leaves it out. `rebuildAll` calls it.
   */
  rebuildSearchIndex?(): Promise<void>;
  recentChanges(limit: number): Promise<RecentChange[]>;
  /** Existing pages that link to `slug`, sorted by title. */
  backlinks(slug: string): Promise<PageLink[]>;
  /** Slugs of every page that links to `slug`. */
  linkedFrom(slug: string): Promise<string[]>;
  /** Slugs this page currently links to. */
  linksOf(slug: string): Promise<string[]>;
  /** Returns the subset of `slugs` that are existing pages. */
  existingSlugs(slugs: readonly string[]): Promise<Set<string>>;
  /** Stores a revision that is not published (pending review). */
  insertRevision(revision: RevisionRecord): Promise<void>;
  /**
   * Stores a published revision, makes `page` the current state and replaces its outgoing
   * links, all in one transaction. A tag that the vocabulary does not hold becomes a
   * proposed one. Throws `RevisionConflictError`, and stores nothing, if
   * the page's current revision is no longer `revision.parentRevisionId`.
   */
  publishRevision(
    revision: RevisionRecord,
    page: PageRecord,
    links: readonly string[],
  ): Promise<void>;
  /**
   * Publishes a revision that waited for review: marks it published at `publishedAt`, makes
   * `page` the current state and replaces its outgoing links, in one transaction. Throws
   * `RevisionConflictError`, and changes nothing, if the page's current revision is no
   * longer the revision's parent.
   */
  publishPendingRevision(
    revision: RevisionRecord,
    publishedAt: string,
    page: PageRecord,
    links: readonly string[],
  ): Promise<void>;
}

/** Another edit to the same page was published first. */
export class RevisionConflictError extends Error {
  constructor(readonly slug: string) {
    super(`Page "${slug}" changed since this edit started`);
    this.name = 'RevisionConflictError';
  }
}

export interface StoredHtml {
  /** The text of the file: HTML, unless `contentType` says otherwise. */
  html: string;
  contentType?: string;
  etag: string;
  cacheTags: string[];
  /** A path on this site. The URL then answers with a permanent redirect, not with `html`. */
  redirect?: string;
}

export interface HtmlStore {
  put(key: string, value: StoredHtml): Promise<void>;
  get(key: string): Promise<StoredHtml | null>;
  delete(key: string): Promise<void>;
  /** Every stored key that starts with `prefix`. */
  list(prefix: string): Promise<string[]>;
}

export interface CachePurger {
  purgeTags(tags: readonly string[]): Promise<void>;
}
