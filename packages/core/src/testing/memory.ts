import type { PageRecord, PageSummary, RevisionRecord } from '../page.js';
import { placeTypeSlugs } from '../page.js';
import type {
  CachePurger,
  HtmlStore,
  PageFilter,
  PageLink,
  PageRepository,
  RecentChange,
  StoredHtml,
} from '../storage.js';
import { RevisionConflictError } from '../storage.js';

export class InMemoryPageRepository implements PageRepository {
  readonly pages = new Map<string, PageRecord>();
  readonly revisions = new Map<string, RevisionRecord>();
  readonly links = new Map<string, string[]>();
  readonly authorNames = new Map<string, string>();

  async getPage(slug: string) {
    return this.pages.get(slug) ?? null;
  }

  async getRevision(id: string) {
    return this.revisions.get(id) ?? null;
  }

  async listPages(filter: PageFilter = {}): Promise<PageSummary[]> {
    return [...this.pages.values()].filter(
      (p) =>
        (filter.area === undefined || p.area === filter.area) &&
        (filter.placeType === undefined || placeTypeSlugs(p).includes(filter.placeType)) &&
        (filter.tag === undefined || p.tags.includes(filter.tag)),
    );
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

  async listTags(): Promise<string[]> {
    return [...new Set([...this.pages.values()].flatMap((p) => p.tags))].sort();
  }

  async insertRevision(revision: RevisionRecord): Promise<void> {
    this.revisions.set(revision.id, revision);
  }

  async publishRevision(
    revision: RevisionRecord,
    page: PageRecord,
    links: readonly string[],
  ): Promise<void> {
    const current = this.pages.get(page.slug)?.currentRevisionId ?? null;
    if (current !== revision.parentRevisionId) throw new RevisionConflictError(page.slug);
    this.revisions.set(revision.id, revision);
    this.pages.set(page.slug, page);
    this.links.set(page.slug, [...links]);
  }

  async publishPendingRevision(
    revision: RevisionRecord,
    _publishedAt: string,
    page: PageRecord,
    links: readonly string[],
  ): Promise<void> {
    if (this.revisions.get(revision.id)?.status !== 'pending')
      throw new RevisionConflictError(page.slug);
    await this.publishRevision({ ...revision, status: 'published' }, page, links);
  }
}

export class InMemoryHtmlStore implements HtmlStore {
  readonly objects = new Map<string, StoredHtml>();

  async put(key: string, value: StoredHtml): Promise<void> {
    this.objects.set(key, value);
  }

  async get(key: string): Promise<StoredHtml | null> {
    return this.objects.get(key) ?? null;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async list(prefix: string): Promise<string[]> {
    return [...this.objects.keys()].filter((key) => key.startsWith(prefix)).sort();
  }
}

export class RecordingPurger implements CachePurger {
  readonly calls: string[][] = [];

  async purgeTags(tags: readonly string[]): Promise<void> {
    this.calls.push([...tags]);
  }
}
