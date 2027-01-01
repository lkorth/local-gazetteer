import type {
  PageRecord,
  PageSummary,
  RevisionRecord,
  RevisionStatus,
  StoredRevision,
} from './page.js';
import type { RenderTarget } from './routes.js';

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
  /** Null if a moderator hid this version. */
  summary: string | null;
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
  /** Null for a hidden version, and if the visitor may not read it (`canReadEdit`). */
  summary: string | null;
  status: RevisionStatus;
  /**
   * True for an edit that waits although its author sent a newer version of it. Nobody has to
   * review it (decision 0008).
   */
  replaced?: boolean;
  /** The edit whose changes this version added to newer ones of the page (decision 0035). */
  combines?: string;
  /** The version in which this edit went live together with newer changes. */
  combinedAs?: string;
  /** True if a moderator hid the text and the summary (decision 0031). */
  hidden?: boolean;
  createdAt: string;
  publishedAt: string | null;
}

/** A revision to store. */
export interface NewRevision extends RevisionRecord {
  /** The id of the old version that it restores. The database doesn't keep it. */
  restores?: string | undefined;
}

/** The decision about an edit that waits, as the audit log keeps it. */
export interface Review {
  /** The id of the row in the audit log. */
  id: string;
  reviewerId: string;
  region: string | null;
  at: string;
}

export interface PageLink {
  slug: string;
  title: string;
}

/** What the text of a page names. The database keeps it for the current revision. */
export interface PageReferences {
  /** Slugs of pages and entries. */
  links: readonly string[];
  /** Ids of photos. The ones that don't exist are left out of the database. */
  photos: readonly string[];
  /** The one of `photos` that is the main photo of the page. */
  mainPhoto?: string | undefined;
}

/** A static output that waits for a render, with its storage key. */
export interface QueuedTarget {
  key: string;
  target: RenderTarget;
}

/** The static outputs that a publish makes stale, all worked out from one site version. */
export interface PublishRenders {
  /** That site version. If the database has another one by now, nothing is stored. */
  plannedAt: number;
  /** The ones that the publish renders itself. */
  targets: readonly QueuedTarget[];
  /** Until this time, in milliseconds, nobody else renders them. */
  heldUntil: number;
  /** The ones that it leaves to others. */
  later: readonly QueuedTarget[];
}

/**
 * The lists (`listPages`, `recentChanges`, `backlinks`) leave out the description page of a
 * retired entry, because readers cannot reach it. `getPage` still returns it.
 */
export interface PageRepository {
  getPage(slug: string): Promise<PageRecord | null>;
  /** A version of a page. One that a moderator hid comes without its text. */
  getRevision(id: string): Promise<StoredRevision | null>;
  /** True for a protected page. Only pages that exist can be one. */
  needsApproval(slug: string): Promise<boolean>;
  listPages(filter?: PageFilter): Promise<PageSummary[]>;
  /** The slugs of the description pages in `titles`, by slug, that have another title. */
  otherTitles(titles: ReadonlyMap<string, string>): Promise<string[]>;
  /**
   * Fills the next part of the search index again, from the current revisions of the pages whose
   * slugs come after `after`, and notes the main photo of each one for the results. Returns the
   * last slug of the part, to start the next one, or null if no more pages come. Optional: a
   * repository without a search index leaves it out.
   */
  rebuildSearchIndex?(after: string): Promise<string | null>;
  recentChanges(limit: number): Promise<RecentChange[]>;
  /** Existing pages that link to `slug`, sorted by title. */
  backlinks(slug: string): Promise<PageLink[]>;
  /** Slugs of every page that links to `slug`. */
  linkedFrom(slug: string): Promise<string[]>;
  /** Slugs this page currently links to. */
  linksOf(slug: string): Promise<string[]>;
  /** Returns the subset of `slugs` that are existing pages. */
  existingSlugs(slugs: readonly string[]): Promise<Set<string>>;
  /**
   * Stores a revision that is not published (pending review). `knownEdit` is the author's own edit
   * of the page that waited when they started, or null if there was none. If another one waits by
   * now, this throws `OtherVersionError` and stores nothing. Without it, there is no such check.
   * Throws `HiddenVersionError` like `publishRevision`.
   */
  insertRevision(revision: NewRevision, knownEdit?: string | null): Promise<void>;
  /**
   * Stores a published revision, makes `page` the current state and replaces its
   * references, all in one transaction. A tag that the vocabulary does not hold becomes a
   * proposed one. The transaction also queues `renders`. Returns the site version that the
   * transaction left. Throws `RevisionConflictError`, and stores nothing, if the page's
   * current revision is no longer `revision.parentRevisionId`, `StalePlanError` if the site
   * changed since `renders` was worked out, and `ProtectedPageError` if the page is protected
   * and the author is not an active moderator or admin. It throws `HiddenVersionError` if a moderator
   * hid the version that `revision` restores.
   */
  publishRevision(
    revision: NewRevision,
    page: PageRecord,
    references: PageReferences,
    renders?: PublishRenders,
  ): Promise<number>;
  /**
   * Publishes a revision that waited for review: marks it published at `review.at`, writes the
   * review to the audit log, makes `page` the current state, replaces its references and
   * queues `renders`, in one transaction. Returns the same as `publishRevision`, and throws the
   * same, but `ReviewRefusedError` in place of `ProtectedPageError`. If the revision has
   * `combines`, nobody stored it yet, and the edit that it names is the one that waited.
   */
  publishPendingRevision(
    revision: RevisionRecord,
    review: Review,
    page: PageRecord,
    references: PageReferences,
    renders?: PublishRenders,
  ): Promise<number>;
  /**
   * A number that every publish and every change to the vocabulary raises in its own
   * transaction. Read it before anything else that a render needs: the data is then at
   * least as new as the number says.
   */
  siteVersion(): Promise<number>;
  /**
   * Raises the site version above `version` and above its own value, and returns it. The
   * pages in the render queue get the new version too, so a render that started before
   * cannot take them off.
   */
  raiseSiteVersion(version: number): Promise<number>;
}

/** Another edit to the same page was published first. */
export class RevisionConflictError extends Error {
  constructor(readonly slug: string) {
    super(`Page "${slug}" changed since this edit started`);
    this.name = 'RevisionConflictError';
  }
}

/** A moderator hid the version that someone restores. */
export class HiddenVersionError extends Error {
  constructor(
    readonly revisionId: string,
    options?: ErrorOptions,
  ) {
    super(`The version "${revisionId}" is hidden`, options);
    this.name = 'HiddenVersionError';
  }
}

/** The author sent another edit of the page that waits, and this one doesn't know about it. */
export class OtherVersionError extends Error {
  constructor(readonly slug: string) {
    super(`Another edit of "${slug}" by this author waits for review`);
    this.name = 'OtherVersionError';
  }
}

/** The page is protected, and the author of the edit may not publish it there. */
export class ProtectedPageError extends Error {
  constructor(
    readonly slug: string,
    options?: ErrorOptions,
  ) {
    super(`Changes to "${slug}" need approval`, options);
    this.name = 'ProtectedPageError';
  }
}

/**
 * The reviewer may not decide about this edit: the page or the role changed, or its author sent a
 * newer version.
 */
export class ReviewRefusedError extends Error {
  constructor(options?: ErrorOptions) {
    super('This account may not decide about this edit', options);
    this.name = 'ReviewRefusedError';
  }
}

/** The site changed after the renders of a change were worked out. Work them out again. */
export class StalePlanError extends Error {
  constructor(options?: ErrorOptions) {
    super('The site changed since the pages to render were worked out', options);
    this.name = 'StalePlanError';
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
  /** The site version that was read before the data of this page. */
  version: number;
}

export interface StoredKey {
  key: string;
  version: number;
  /** True for the mark that `remove` leaves. */
  removed: boolean;
}

/**
 * Rendered pages. A stored page never gives way to an older one (decision 0016): `put` and
 * `remove` change nothing if the stored copy, or the mark of a removed one, has a higher
 * version. Both return the version that is stored afterwards.
 */
export interface HtmlStore {
  put(key: string, value: StoredHtml): Promise<number>;
  /**
   * Removes a page. A mark with the version stays, so a render that read older data cannot
   * bring the page back.
   */
  remove(key: string, version: number): Promise<number>;
  /** The page, or null if there is none or it was removed. */
  get(key: string): Promise<StoredHtml | null>;
  /** True if `copy`, from `get`, is still the stored page. */
  isCurrent(key: string, copy: StoredHtml): Promise<boolean>;
  /** Every stored key that starts with `prefix`, removed pages included. */
  list(prefix: string): Promise<StoredKey[]>;
}

export interface CachePurger {
  purgeTags(tags: readonly string[]): Promise<void>;
}
