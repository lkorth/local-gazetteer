import type { PageRecord, PageSummary, RevisionRecord, StoredRevision } from '../page.js';
import { placeTypeSlugs } from '../page.js';
import type {
  CachePurger,
  HtmlStore,
  PageFilter,
  PageLink,
  PageReferences,
  PageRepository,
  PublishRenders,
  RecentChange,
  Review,
  StoredHtml,
  StoredKey,
} from '../storage.js';
import { RevisionConflictError, StalePlanError } from '../storage.js';

export class InMemoryPageRepository implements PageRepository {
  readonly pages = new Map<string, PageRecord>();
  readonly revisions = new Map<string, RevisionRecord>();
  readonly links = new Map<string, string[]>();
  readonly authorNames = new Map<string, string>();
  /** The slugs of protected pages. The fake knows no roles, so it refuses nothing for them. */
  readonly protectedPages = new Set<string>();
  private version = 1;

  async getPage(slug: string) {
    return this.pages.get(slug) ?? null;
  }

  async getRevision(id: string): Promise<StoredRevision | null> {
    return this.revisions.get(id) ?? null;
  }

  async needsApproval(slug: string) {
    return this.protectedPages.has(slug);
  }

  async listPages(filter: PageFilter = {}): Promise<PageSummary[]> {
    return [...this.pages.values()].filter(
      (p) =>
        (filter.area === undefined || p.area === filter.area) &&
        (filter.placeType === undefined || placeTypeSlugs(p).includes(filter.placeType)) &&
        (filter.tag === undefined || p.tags.includes(filter.tag)),
    );
  }

  async otherTitles(titles: ReadonlyMap<string, string>): Promise<string[]> {
    return [...this.pages.values()]
      .filter((p) => p.type === 'description' && titles.has(p.slug))
      .filter((p) => p.title !== titles.get(p.slug))
      .map((p) => p.slug)
      .sort();
  }

  async recentChanges(limit: number): Promise<RecentChange[]> {
    return [...this.revisions.values()]
      .filter((r) => r.status === 'published')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .slice(0, limit)
      .map((r) => ({
        revisionId: r.id,
        slug: r.slug,
        title: this.pages.get(r.slug)?.title ?? r.slug,
        summary: r.summary,
        authorName: this.authorNames.get(r.authorId) ?? r.authorId,
        createdAt: r.createdAt,
      }));
  }

  async backlinks(slug: string): Promise<PageLink[]> {
    const from = await this.linkedFrom(slug);
    return from
      .map((s) => this.pages.get(s))
      .filter((p): p is PageRecord => p !== undefined)
      .map((p) => ({ slug: p.slug, title: p.title }))
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  async linkedFrom(slug: string): Promise<string[]> {
    return [...this.links.entries()]
      .filter(([, to]) => to.includes(slug))
      .map(([from]) => from)
      .sort();
  }

  async linksOf(slug: string): Promise<string[]> {
    return this.links.get(slug) ?? [];
  }

  async existingSlugs(slugs: readonly string[]): Promise<Set<string>> {
    return new Set(slugs.filter((s) => this.pages.has(s)));
  }

  async insertRevision(revision: RevisionRecord): Promise<void> {
    this.revisions.set(revision.id, revision);
  }

  async publishRevision(
    revision: RevisionRecord,
    page: PageRecord,
    references: PageReferences,
    renders?: PublishRenders,
  ): Promise<number> {
    if (renders && renders.plannedAt !== this.version) throw new StalePlanError();
    const current = this.pages.get(page.slug)?.currentRevisionId ?? null;
    if (current !== revision.parentRevisionId) throw new RevisionConflictError(page.slug);
    this.revisions.set(revision.id, revision);
    this.pages.set(page.slug, page);
    this.links.set(page.slug, [...references.links]);
    return ++this.version;
  }

  async publishPendingRevision(
    revision: RevisionRecord,
    _review: Review,
    page: PageRecord,
    references: PageReferences,
    renders?: PublishRenders,
  ): Promise<number> {
    if (this.revisions.get(revision.combines ?? revision.id)?.status !== 'pending')
      throw new RevisionConflictError(page.slug);
    return this.publishRevision({ ...revision, status: 'published' }, page, references, renders);
  }

  async siteVersion(): Promise<number> {
    return this.version;
  }

  async raiseSiteVersion(version: number): Promise<number> {
    return (this.version = Math.max(this.version, version) + 1);
  }
}

export class InMemoryHtmlStore implements HtmlStore {
  /** Stored pages. A removed one is only a version. */
  readonly objects = new Map<string, StoredHtml | { version: number }>();

  async put(key: string, value: StoredHtml): Promise<number> {
    return this.write(key, value);
  }

  async remove(key: string, version: number): Promise<number> {
    return this.write(key, { version });
  }

  async get(key: string): Promise<StoredHtml | null> {
    const stored = this.objects.get(key);
    return stored && 'html' in stored ? stored : null;
  }

  async isCurrent(key: string, copy: StoredHtml): Promise<boolean> {
    return this.objects.get(key) === copy;
  }

  async list(prefix: string): Promise<StoredKey[]> {
    return [...this.objects]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, stored]) => ({ key, version: stored.version, removed: !('html' in stored) }))
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  private write(key: string, value: StoredHtml | { version: number }): number {
    const stored = this.objects.get(key);
    if (stored && stored.version > value.version) return stored.version;
    this.objects.set(key, value);
    return value.version;
  }
}

export class RecordingPurger implements CachePurger {
  readonly calls: string[][] = [];

  async purgeTags(tags: readonly string[]): Promise<void> {
    this.calls.push([...tags]);
  }
}
