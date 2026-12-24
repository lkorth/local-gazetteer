import type {
  AuthorStanding,
  CachePurger,
  GazetteerConfig,
  HtmlStore,
  PageFilter,
  PageFrontmatter,
  PageLink,
  PageRecord,
  PageRepository,
  PageSummary,
  RecentChange,
  RenderTarget,
  RevisionRecord,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  ALL_HTML_TAG,
  allTargets,
  RESERVED_SLUGS,
  currentArea,
  currentEventCategories,
  currentPlaceTypes,
  currentTags,
  slugsCountedUnder,
  MAX_EDIT_SUMMARY_LENGTH,
  RevisionConflictError,
  decideRevisionStatus,
  describedEntry,
  descriptionSlug,
  findArea,
  findGroup,
  findPlaceType,
  fnv1a,
  linkedEntries,
  parseEntrySlug,
  parsePageSource,
  placeTypesOfGroup,
  placeTypeSlugs,
  planRender,
  renderMarkdown,
  replaceTitle,
  routesFor,
  splitFrontmatter,
} from '@local-gazetteer/core';
import type { AssetManifest, PageView, VocabularyContext } from '@local-gazetteer/render';
import {
  renderArea,
  renderAreaIndex,
  renderGroup,
  renderEventCategory,
  renderEventCategoryIndex,
  renderHome,
  renderMapPlaces,
  renderOffline,
  renderPage,
  renderPlaceType,
  renderPlaceTypeIndex,
  renderRecent,
  renderTag,
  renderTagIndex,
} from '@local-gazetteer/render';

/** Number of entries on the home page and the recent changes page. */
const HOME_RECENT_LIMIT = 10;
const RECENT_LIMIT = 100;

export interface PublishDeps {
  config: GazetteerConfig;
  assets: AssetManifest;
  /** The active vocabulary, read from D1 once per request. */
  vocabulary: Vocabulary;
  /**
   * Reads the vocabulary again. A publish renders with this one, because an entry can change
   * after the request read `vocabulary`. Without it, a publish renders with `vocabulary`.
   */
  loadVocabulary?: () => Promise<Vocabulary>;
  repo: PageRepository;
  html: HtmlStore;
  purger: CachePurger;
  now: () => Date;
  newId: () => string;
  /** Called when a purge fails. The edit still succeeds. */
  onPurgeError?: (error: unknown) => void;
}

export interface RevisionInput {
  slug: string;
  source: string;
  summary: string;
  author: { id: string } & AuthorStanding;
  /**
   * The revision the editor started from, or null for a new page. If the page changed
   * since then, the edit is refused as a conflict instead of silently overwriting it.
   * Leave it out only for imports and seed data, which edit the latest revision.
   */
  baseRevisionId?: string | null;
  /** Override the timestamp, for imports and seed data. */
  createdAt?: string;
}

export interface RevisionOptions {
  /**
   * Render and purge the affected pages. Defaults to true. Bulk imports and the seed pass
   * false, store every revision, and then call `rebuildAll` once.
   */
  render?: boolean;
}

/** Targets rendered at the same time. Keeps D1 and R2 busy without flooding them. */
const RENDER_CONCURRENCY = 6;

export type RevisionResult =
  | { ok: true; status: 'published'; revisionId: string; rendered: string[] }
  | { ok: true; status: 'pending'; revisionId: string }
  | { ok: false; errors: string[]; conflict?: true };

/**
 * The write path: validate, store the revision, and if it is published,
 * render every static output it affects and purge those from the cache.
 */
export async function submitRevision(
  deps: PublishDeps,
  input: RevisionInput,
  options: RevisionOptions = {},
): Promise<RevisionResult> {
  const render = options.render ?? true;
  const routes = routesFor(deps.config);
  if (!routes.isValidStorageSlug(input.slug))
    return { ok: false, errors: [`"${input.slug}" cannot be used as a page name`] };

  const parsed = parsePageSource(input.source, deps.config, deps.vocabulary);
  if (!parsed.ok) return parsed;
  const slugErrors = routes.checkPage(input.slug, parsed.value.frontmatter, deps.vocabulary);
  if (slugErrors.length) return { ok: false, errors: slugErrors };

  const status = decideRevisionStatus(input.author, deps.config.moderation);
  if (status === 'refused') return { ok: false, errors: ['This account cannot edit'] };

  const summary = input.summary.trim();
  if (summary.length > MAX_EDIT_SUMMARY_LENGTH)
    return {
      ok: false,
      errors: [
        `The description of your change must be ${MAX_EDIT_SUMMARY_LENGTH} characters or fewer`,
      ],
    };

  const existing = await deps.repo.getPage(input.slug);
  const current = existing?.currentRevisionId ?? null;
  if (input.baseRevisionId !== undefined && input.baseRevisionId !== current)
    return conflict(input.slug);
  if (existing) {
    const currentRevision = await deps.repo.getRevision(existing.currentRevisionId);
    if (currentRevision?.source === input.source)
      return { ok: false, errors: ['This edit changes nothing on the page'] };
  }

  const createdAt = input.createdAt ?? deps.now().toISOString();
  const revisionId = deps.newId();
  const revision: RevisionRecord = {
    id: revisionId,
    slug: input.slug,
    parentRevisionId: current,
    authorId: input.author.id,
    source: input.source,
    summary,
    status,
    createdAt,
  };
  if (status === 'pending') {
    await deps.repo.insertRevision(revision);
    return { ok: true, status, revisionId };
  }

  return publishParsed(deps, {
    revision,
    frontmatter: parsed.value.frontmatter,
    body: parsed.value.body,
    existing,
    publishedAt: createdAt,
    render,
    store: (page, links) => deps.repo.publishRevision(revision, page, links),
  });
}

export type ReviewDecision = 'approve' | 'reject';

/**
 * Publishes an edit that waited for review, as if its author had published it now.
 * It is refused if the page changed after the author started: approving it would undo
 * the newer edit. Rejecting needs no rendering, so the server does that alone.
 */
export async function approveRevision(
  deps: PublishDeps,
  revisionId: string,
): Promise<RevisionResult> {
  const revision = await deps.repo.getRevision(revisionId);
  if (revision?.status !== 'pending')
    return { ok: false, errors: ['This edit is not waiting for review'] };
  const routes = routesFor(deps.config);
  const parsed = parsePageSource(revision.source, deps.config, deps.vocabulary);
  if (!parsed.ok) return parsed;
  const slugErrors = routes.checkPage(revision.slug, parsed.value.frontmatter, deps.vocabulary);
  if (slugErrors.length) return { ok: false, errors: slugErrors };

  const existing = await deps.repo.getPage(revision.slug);
  if ((existing?.currentRevisionId ?? null) !== revision.parentRevisionId)
    return staleReview(revision.slug);
  const publishedAt = deps.now().toISOString();
  const result = await publishParsed(deps, {
    revision,
    frontmatter: parsed.value.frontmatter,
    body: parsed.value.body,
    existing,
    publishedAt,
    render: true,
    store: (page, links) => deps.repo.publishPendingRevision(revision, publishedAt, page, links),
  });
  return result.ok || !result.conflict ? result : staleReview(revision.slug);
}

function staleReview(slug: string): RevisionResult {
  return {
    ok: false,
    conflict: true,
    errors: [
      `"${slug}" changed after this edit was made, so approving it would undo the newer edit`,
    ],
  };
}

interface PublishInput {
  revision: RevisionRecord;
  frontmatter: PageFrontmatter;
  body: string;
  existing: PageRecord | null;
  /** When the revision goes live. */
  publishedAt: string;
  render: boolean;
  /** Stores the revision and the page in one transaction. */
  store: (page: PageRecord, links: readonly string[]) => Promise<void>;
}

/** Stores a published revision, then renders and purges the pages it affects. */
async function publishParsed(deps: PublishDeps, input: PublishInput): Promise<RevisionResult> {
  const { revision, frontmatter, existing } = input;
  const slug = revision.slug;
  const { links } = renderMarkdown(input.body, {
    siteOrigin: deps.config.site.origin,
    entry: linkedEntries(routesFor(deps.config), deps.vocabulary),
  });
  const [linksBefore, linkedFrom] = input.render
    ? await Promise.all([
        existing ? deps.repo.linksOf(slug) : Promise.resolve([]),
        deps.repo.linkedFrom(slug),
      ])
    : [[], []];

  const page: PageRecord = {
    ...frontmatter,
    slug,
    currentRevisionId: revision.id,
    createdAt: existing?.createdAt ?? input.publishedAt,
    updatedAt: input.publishedAt,
  };
  try {
    await input.store(
      page,
      links.filter((s) => s !== slug),
    );
  } catch (error) {
    if (error instanceof RevisionConflictError) return conflict(slug);
    throw error;
  }

  const status = 'published';
  if (!input.render) return { ok: true, status, revisionId: revision.id, rendered: [] };

  // A change that commits after the page is stored finds the page and renders it. This finds
  // the changes that committed before.
  const vocabulary = (await deps.loadVocabulary?.()) ?? deps.vocabulary;
  const targets = planRender(routesFor(deps.config), vocabulary, {
    slug,
    before: existing,
    after: frontmatter,
    linksBefore,
    linksAfter: links,
    linkedFrom,
  });
  const rendered = await renderTargets({ ...deps, vocabulary }, targets);
  const stored = rendered.filter((r) => !r.removed).map((r) => r.key);
  return { ok: true, status, revisionId: revision.id, rendered: stored };
}

function conflict(slug: string): RevisionResult {
  return {
    ok: false,
    conflict: true,
    errors: [`Someone else changed "${slug}" while you were editing. Reload it and try again.`],
  };
}

/**
 * Renders every static output from the database, deletes stored pages that no longer have
 * a source (a tag nobody uses, an empty listing, the old area path), and purges every
 * cached page. Use after a theme change, a configuration change or a restore.
 *
 * Before it renders, it gives description pages the names of their entries (see
 * `syncDescriptionTitles`). It refuses to start, and changes nothing, if a page has a slug
 * that the engine or the area path now reserves: readers cannot reach that page.
 */
export async function rebuildAll(deps: PublishDeps): Promise<string[]> {
  const { config } = deps;
  const routes = routesFor(config);
  const reserved = new Set([...RESERVED_SLUGS, routes.areaPath, ...(config.formerAreaPaths ?? [])]);
  const blocked = [...(await deps.repo.existingSlugs([...reserved]))].sort();
  if (blocked.length) {
    throw new Error(
      `These pages use a slug that the engine or the area path reserves: ${blocked.join(', ')}. ` +
        'If it is the area path, choose another areaPath in the configuration.',
    );
  }
  let pages = await deps.repo.listPages();
  const sync = await syncDescriptionTitles(deps, pages);
  for (const { slug, reason } of sync.skipped)
    console.warn(`rebuildAll: the page "${slug}" keeps its old title: ${reason}`);
  // A renamed page has a new title in the list.
  if (sync.renamed.length) pages = await deps.repo.listPages();
  await deps.repo.rebuildSearchIndex?.();
  const targets = allTargets(routes, deps.vocabulary, pages);
  const rendered = await renderTargets(
    deps,
    targets,
    async (written) => {
      const keep = new Set(written.filter((r) => !r.removed).map((r) => r.key));
      const stale = (await deps.html.list('html/')).filter((key) => !keep.has(key));
      await Promise.all(stale.map((key) => deps.html.delete(key)));
      // One tag covers every page for the global purge. The per-path tags let a purger that
      // cannot purge by tag (the local Cache API) still remove each page.
      await purge(deps, [
        ALL_HTML_TAG,
        ...written.flatMap((r) => r.tags),
        ...stale.map(pathTagOfKey),
      ]);
    },
    { removeEmpty: false },
  );
  return rendered.filter((r) => !r.removed).map((r) => r.key);
}

/** The account that owns pages the engine creates itself. Migration 0001 creates it. */
const SYSTEM_AUTHOR = {
  id: 'system',
  trustLevel: 'admin',
  publishedEditCount: 0,
  status: 'active',
} as const;

export interface TitleSyncResult {
  /** Description pages that got their entry's name as their title. */
  renamed: string[];
  /** Pages that could not be updated, with the reason. The next rebuild tries again. */
  skipped: { slug: string; reason: string }[];
}

/**
 * Gives every description page the name of its entry as its title. `pages` saves a read
 * when the caller has the page list already. Only the admin pages
 * rename an entry, and `submitRevision` refuses any other title for a description page.
 * The system account makes the edits. Nothing is rendered: `rebuildAll` does that.
 */
export async function syncDescriptionTitles(
  deps: PublishDeps,
  pages?: readonly PageSummary[],
): Promise<TitleSyncResult> {
  const result: TitleSyncResult = { renamed: [], skipped: [] };
  const all = pages ?? (await deps.repo.listPages());
  for (const summary of all.filter((p) => p.type === 'description')) {
    const name = describedEntry(deps.vocabulary, summary.slug)?.entry.name;
    if (name === undefined || summary.title === name) continue;
    const page = await deps.repo.getPage(summary.slug);
    const revision = page ? await deps.repo.getRevision(page.currentRevisionId) : null;
    const source = revision ? replaceTitle(revision.source, name) : null;
    if (!page || source === null) {
      result.skipped.push({ slug: summary.slug, reason: 'its source has no readable frontmatter' });
      continue;
    }
    const outcome = await submitRevision(
      deps,
      {
        slug: page.slug,
        source,
        summary: `Renamed to "${name}"`,
        author: SYSTEM_AUTHOR,
        // If someone else changes the page first, keep their edit. The next rebuild retries.
        baseRevisionId: page.currentRevisionId,
      },
      { render: false },
    );
    if (outcome.ok) result.renamed.push(page.slug);
    else if (outcome.conflict)
      result.skipped.push({ slug: page.slug, reason: 'someone else changed it first' });
    else result.skipped.push({ slug: page.slug, reason: outcome.errors.join('; ') });
  }
  return result;
}

/** `html/elm-park.html` → `path:/elm-park`. */
function pathTagOfKey(key: string): string {
  const path = key.slice('html'.length, -'.html'.length);
  return `path:${path === '/index' ? '/' : path}`;
}

interface Written {
  key: string;
  tags: string[];
  /** True if the target has nothing to show, so its stored page was deleted. */
  removed: boolean;
}

/**
 * Renders and stores `targets`, then calls `after` with everything that was stored. By
 * default, that purges their paths. The listing of a retired entry with a replacement is
 * stored as a redirect. A target
 * with nothing to show, such as a listing that became empty, loses its stored page, and
 * `after` gets it too, so its path is purged. If a render or a write fails, `after` still
 * runs with what was stored before the error, so those pages are purged, and the error is
 * rethrown. The database is the source of truth:
 * `rebuildAll` repairs any page a failed publish left out of date.
 */
export async function renderTargets(
  deps: PublishDeps,
  targets: readonly RenderTarget[],
  after: (written: Written[]) => Promise<void> = (written) =>
    purge(
      deps,
      written.flatMap((r) => r.tags),
    ),
  options: { removeEmpty: boolean } = { removeEmpty: true },
): Promise<Written[]> {
  const routes = routesFor(deps.config);
  // Listings on the home page, the indexes and every listing page read the same page list.
  // Read it once per publish instead of once per target.
  const shared: PublishDeps = { ...deps, repo: shareListings(deps.repo) };
  const results: (Written | null)[] = new Array(targets.length).fill(null);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (next < targets.length && !failed) {
      const index = next++;
      const target = targets[index] as RenderTarget;
      const key = routes.targetKey(target);
      const tags = routes.targetCacheTags(target);
      const pathTags = tags.filter((t) => t !== ALL_HTML_TAG);
      const redirect = routes.replacementPath(target, deps.vocabulary);
      if (redirect !== null) {
        const etag = fnv1a(redirect);
        await deps.html.put(key, { html: '', etag, cacheTags: tags, redirect });
        results[index] = { key, tags: pathTags, removed: false };
        continue;
      }
      const html = await renderTarget(shared, target);
      if (html === null) {
        // A page that does not exist was never stored, because pages are never deleted.
        // A full rebuild deletes every page it did not write, so it skips this step too.
        if (target.kind !== 'page' && options.removeEmpty) {
          await deps.html.delete(key);
          results[index] = { key, tags: pathTags, removed: true };
        }
        continue;
      }
      const contentType =
        target.kind === 'map-places' ? { contentType: 'application/geo+json' } : {};
      await deps.html.put(key, { html, etag: fnv1a(html), cacheTags: tags, ...contentType });
      results[index] = { key, tags: pathTags, removed: false };
    }
  };
  const workers = Array.from({ length: Math.min(RENDER_CONCURRENCY, targets.length) }, () =>
    worker().catch((error: unknown) => {
      failed = true;
      throw error;
    }),
  );
  const settled = await Promise.allSettled(workers);
  // Keep the order of `targets`, so results are deterministic.
  const written = results.filter((r): r is Written => r !== null);
  await after(written);
  const failure = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
  if (failure) throw failure.reason;
  return written;
}

/**
 * Wraps a repository so that, for its lifetime, the full page list and recent changes are
 * read once, and filtered listings are computed from the full list in memory.
 */
function shareListings(repo: PublishDeps['repo']): PublishDeps['repo'] {
  let all: Promise<PageSummary[]> | undefined;
  const recent = new Map<number, Promise<RecentChange[]>>();
  const listAll = () => (all ??= repo.listPages());
  return new Proxy(repo, {
    get(target, property, receiver) {
      if (property === 'listPages') {
        return async (filter: PageFilter = {}) =>
          (await listAll()).filter(
            (p) =>
              (filter.area === undefined || p.area === filter.area) &&
              (filter.placeType === undefined || placeTypeSlugs(p).includes(filter.placeType)) &&
              (filter.tag === undefined || p.tags.includes(filter.tag)),
          );
      }
      if (property === 'recentChanges') {
        return (limit: number) => {
          let result = recent.get(limit);
          if (!result) recent.set(limit, (result = repo.recentChanges(limit)));
          return result;
        };
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** Renders one target from the database, or returns null if it does not exist. */
export async function renderTarget(
  deps: PublishDeps,
  target: RenderTarget,
): Promise<string | null> {
  const { config, repo } = deps;
  const ctx: VocabularyContext = { config, assets: deps.assets, vocabulary: deps.vocabulary };
  switch (target.kind) {
    case 'page': {
      const view = await loadPageView(deps, target.slug);
      return view ? renderPage(ctx, view) : null;
    }
    case 'home': {
      const [recent, pages] = await Promise.all([
        repo.recentChanges(HOME_RECENT_LIMIT),
        repo.listPages(),
      ]);
      return renderHome(ctx, { recent, pages });
    }
    case 'recent':
      return renderRecent(ctx, await repo.recentChanges(RECENT_LIMIT));
    case 'map-places':
      return renderMapPlaces(ctx, await repo.listPages());
    case 'offline':
      return renderOffline(ctx);
    case 'area-index':
      // Rendered even with no areas, so the navigation never leads to a missing page.
      return renderAreaIndex(ctx, await repo.listPages());
    case 'place-type-index':
      return renderPlaceTypeIndex(ctx, await repo.listPages());
    // An entry gets a page when pages name it or its description page exists (decision 0010).
    case 'area': {
      const area = findArea(deps.vocabulary, target.slug);
      if (!area) return null;
      const [all, page] = await Promise.all([
        repo.listPages(),
        loadPageView(deps, descriptionSlug('areas', target.slug)),
      ]);
      // A page that names a retired area counts under the area that replaces it.
      const pages = all.filter((p) => currentArea(deps.vocabulary, p.area) === area);
      if (!pages.length && !page) return null;
      return renderArea(ctx, { area, pages, ...(page ? { page } : {}) });
    }
    // Groups and place types share /types/<slug>, and `targetFromPath` gives back a
    // place-type target for both, so either kind renders whichever entry has the slug.
    case 'group':
    case 'place-type': {
      const placeType = findPlaceType(deps.vocabulary, target.slug);
      const group = placeType ? undefined : findGroup(deps.vocabulary, target.slug);
      if (!placeType && !group) return null;
      const page = await loadPageView(deps, descriptionSlug('types', target.slug));
      const withPage = page ? { page } : {};
      if (placeType) {
        const pages = (await repo.listPages()).filter((p) =>
          currentPlaceTypes(deps.vocabulary, p).includes(placeType),
        );
        if (!pages.length && !page) return null;
        return renderPlaceType(ctx, { placeType, pages, ...withPage });
      }
      if (!group) return null;
      const types = new Set(placeTypesOfGroup(deps.vocabulary, group.slug).map((t) => t.slug));
      const all = await repo.listPages();
      const pages = all.filter((p) =>
        currentPlaceTypes(deps.vocabulary, p).some((t) => types.has(t.slug)),
      );
      // A place type with a description page has a listing, so its group links to it.
      const descriptions = all.filter((p) => {
        const entry = parseEntrySlug(p.slug);
        return entry?.prefix === 'types' && types.has(entry.slug);
      });
      if (!pages.length && !page && !descriptions.length) return null;
      return renderGroup(ctx, { group, pages, descriptions, ...withPage });
    }
    case 'event-category-index':
      return renderEventCategoryIndex(ctx, await repo.listPages());
    case 'event-category': {
      const category = deps.vocabulary.eventCategories.find((e) => e.slug === target.slug);
      if (!category) return null;
      const [all, page] = await Promise.all([
        repo.listPages(),
        loadPageView(deps, descriptionSlug('events', target.slug)),
      ]);
      const pages = all.filter((p) =>
        currentEventCategories(deps.vocabulary, p.eventCategories).includes(category),
      );
      if (!pages.length && !page) return null;
      return renderEventCategory(ctx, { category, pages, ...(page ? { page } : {}) });
    }
    case 'tag-index':
      return renderTagIndex(ctx, await repo.listPages());
    case 'tag': {
      const tag = deps.vocabulary.tags.find((t) => t.slug === target.slug);
      if (!tag) return null;
      const [all, page] = await Promise.all([
        repo.listPages(),
        loadPageView(deps, descriptionSlug('tags', target.slug)),
      ]);
      const pages = all.filter((p) => currentTags(deps.vocabulary, p.tags).includes(tag));
      if (!pages.length && !page) return null;
      return renderTag(ctx, { tag, pages, ...(page ? { page } : {}) });
    }
  }
}

/** A page's rendered body and backlinks, or null if the page does not exist. */
async function loadPageView(deps: PublishDeps, slug: string): Promise<PageView | null> {
  const { config, repo } = deps;
  const page = await repo.getPage(slug);
  if (!page) return null;
  const revision = await repo.getRevision(page.currentRevisionId);
  const parsed = revision ? parsePageSource(revision.source, config, deps.vocabulary) : null;
  // A page whose stored source no longer validates (for example after a config change)
  // still renders its body, so content never disappears silently.
  const source = revision?.source ?? '';
  const body = parsed?.ok ? parsed.value.body : (splitFrontmatter(source)?.body ?? source);
  const linked = await repo.linksOf(page.slug);
  const existing = await repo.existingSlugs(linked);
  const { html } = renderMarkdown(body, {
    siteOrigin: config.site.origin,
    pageExists: (s) => s === page.slug || existing.has(s),
    entry: linkedEntries(routesFor(config), deps.vocabulary),
  });
  return { page, bodyHtml: html, backlinks: await backlinksOf(deps, page.slug) };
}

/** Pages that link to this page. A link to a retired entry counts for its replacement. */
async function backlinksOf(deps: PublishDeps, slug: string): Promise<PageLink[]> {
  const entry = parseEntrySlug(slug);
  if (!entry) return deps.repo.backlinks(slug);
  const slugs = slugsCountedUnder(deps.vocabulary, entry.prefix, entry.slug);
  const lists = await Promise.all(
    slugs.map((s) => deps.repo.backlinks(descriptionSlug(entry.prefix, s))),
  );
  if (lists.length === 1) return lists.flat();
  const bySlug = new Map(lists.flat().map((l) => [l.slug, l]));
  // Its own text can link to an entry that it replaced later.
  bySlug.delete(slug);
  return [...bySlug.values()].sort((a, b) =>
    a.title.localeCompare(b.title, deps.config.site.language),
  );
}

async function purge(deps: PublishDeps, tags: readonly string[]): Promise<void> {
  if (tags.length === 0) return;
  try {
    await deps.purger.purgeTags([...new Set(tags)]);
  } catch (error) {
    // The new HTML is already stored. A failed purge leaves the old copy at the edge
    // until its TTL runs out (see EDGE_TTL_SECONDS in serve.ts), so it is logged, not fatal.
    (deps.onPurgeError ?? ((e) => console.error('cache purge failed', e)))(error);
  }
}
