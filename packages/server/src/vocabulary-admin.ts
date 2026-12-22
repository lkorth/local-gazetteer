import type {
  EntryData,
  EntryPages,
  FoundEntry,
  PageSummary,
  RenderTarget,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  descriptionSlug,
  placeTypeSlugs,
  planVocabularyRender,
  prefixOf,
  relabeledEntries,
  routesFor,
  withEntry,
  withMoved,
  withRetired,
} from '@local-gazetteer/core';
import type { PublishDeps } from './publish.js';
import { renderTargets, syncDescriptionTitles } from './publish.js';
import type { D1VocabularyRepository, VocabularyChange } from './vocabulary-repository.js';

/**
 * Changes to the vocabulary (decision 0010). Each change runs in one transaction that also
 * queues every page it makes stale. `renderQueued` then renders the queue in parts, so the
 * work of one request stays bounded, and a request that fails leaves a queue to continue.
 *
 * The stale pages follow from the whole vocabulary, so if any entry changed since `deps` was
 * loaded, a change throws `VocabularyConflictError` and does nothing.
 */

/**
 * Pages rendered in one request after a change. Each page costs several calls to D1 and R2,
 * and Workers limit the calls and the CPU time of a request.
 */
export const RENDERS_PER_REQUEST = 100;

export interface VocabularyDeps {
  /** Its vocabulary is the one that the change starts from. */
  publish: PublishDeps;
  vocabulary: D1VocabularyRepository;
  /** The version that came with it, from `loadForChange`. */
  version: number;
}

/** Adds entries, each after the others of its kind. */
export async function addEntries(
  deps: VocabularyDeps,
  entries: readonly EntryData[],
  change: VocabularyChange,
): Promise<void> {
  await commit(
    deps,
    entries.reduce(withEntry, deps.publish.vocabulary),
    entries.flatMap((e) => deps.vocabulary.addEntryStatements(e, change)),
    change,
  );
}

/**
 * Saves the fields of an entry. An entry that was retired is in use again, and a proposed or
 * rejected tag is approved. `version` is the
 * one the admin saw: if the entry changed since, `VocabularyConflictError` is thrown.
 */
export async function saveEntry(
  deps: VocabularyDeps,
  before: FoundEntry,
  entry: EntryData,
  version: string,
  change: VocabularyChange,
): Promise<void> {
  await commit(
    deps,
    withEntry(deps.publish.vocabulary, entry),
    deps.vocabulary.saveStatements(before, entry, version, change),
    change,
  );
}

/**
 * Retires an entry, or gives a retired one another replacement. A proposed tag becomes an
 * alias, or is rejected without a replacement. See `retireProblems`.
 */
export async function retireEntry(
  deps: VocabularyDeps,
  found: FoundEntry,
  replacement: string | null,
  version: string,
  change: VocabularyChange,
): Promise<void> {
  const { entry } = found;
  await commit(
    deps,
    withRetired(deps.publish.vocabulary, entry, replacement),
    deps.vocabulary.retireStatements(found, replacement, version, change),
    change,
  );
}

/** Moves an entry one place among its siblings. Does nothing at the end of the list. */
export async function moveEntry(
  deps: VocabularyDeps,
  entry: EntryData,
  direction: 'up' | 'down',
  change: VocabularyChange,
): Promise<void> {
  const after = withMoved(deps.publish.vocabulary, entry, direction);
  if (!after) return;
  await commit(deps, after, deps.vocabulary.orderStatements(entry, after, change), change);
}

async function commit(
  deps: VocabularyDeps,
  after: Vocabulary,
  statements: readonly D1PreparedStatement[],
  change: VocabularyChange,
): Promise<void> {
  const targets = await staleTargets(deps.publish, after);
  await deps.vocabulary.apply(statements, targets, change.newId(), deps.version);
  // A page that was published since the list was made can name the entry too. A page that is
  // published from now on renders with the changed vocabulary.
  try {
    const known = new Set(targets.map((t) => t.key));
    const missed = (await staleTargets(deps.publish, after)).filter((t) => !known.has(t.key));
    if (missed.length) await deps.vocabulary.queueRenders(missed, change.newId());
  } catch (error) {
    // The change is made, and the targets from before it are in the queue.
    console.error('looking for pages published during a vocabulary change failed', error);
  }
}

async function staleTargets(
  deps: PublishDeps,
  after: Vocabulary,
): Promise<{ key: string; target: RenderTarget }[]> {
  const { repo, vocabulary: before } = deps;
  const pages = await repo.listPages();
  const entries = new Map<string, EntryPages>();
  for (const slug of relabeledEntries(before, after)) {
    const [linkedFrom, page] = await Promise.all([repo.linkedFrom(slug), repo.getPage(slug)]);
    const linksTo = page ? await repo.linksOf(slug) : [];
    entries.set(slug, { linkedFrom, linksTo, tags: page?.tags ?? [] });
  }
  const routes = routesFor(deps.config);
  return planVocabularyRender(routes, { before, after, pages, entries }).map((target) => ({
    key: routes.targetKey(target),
    target,
  }));
}

/**
 * Renders the first pages of the queue, and returns how many still wait. `deps` must hold
 * the vocabulary as it is after the change. First, description pages get the current names
 * of their entries. A failure is logged, and the pages stay in the queue.
 */
export async function renderQueued(
  deps: VocabularyDeps,
  limit = RENDERS_PER_REQUEST,
): Promise<number> {
  const queued = await deps.vocabulary.queuedRenders(limit);
  if (queued.length === 0) return 0;
  try {
    const { skipped } = await syncDescriptionTitles(deps.publish);
    for (const { slug, reason } of skipped)
      console.warn(`renderQueued: the page "${slug}" keeps its old title: ${reason}`);
    await renderTargets(
      deps.publish,
      queued.map((q) => q.target),
    );
    await deps.vocabulary.finishRenders(queued);
  } catch (error) {
    console.error('render after a vocabulary change failed', error);
  }
  return deps.vocabulary.countQueuedRenders();
}

/** Pages that name each entry in their source, by storage slug. Retired entries count too. */
export function pagesNaming(
  pages: readonly Pick<
    PageSummary,
    'area' | 'placeType' | 'otherPlaceTypes' | 'eventCategories' | 'tags'
  >[],
): Map<string, number> {
  const counts = new Map<string, number>();
  const count = (slug: string) => counts.set(slug, (counts.get(slug) ?? 0) + 1);
  for (const page of pages) {
    if (page.area) count(descriptionSlug('areas', page.area));
    for (const slug of placeTypeSlugs(page)) count(descriptionSlug('types', slug));
    for (const slug of page.eventCategories ?? []) count(descriptionSlug('events', slug));
    for (const slug of page.tags) count(descriptionSlug('tags', slug));
  }
  return counts;
}

/** The storage slug of an entry. */
export function storageSlugOf(entry: Pick<EntryData, 'kind' | 'slug'>): string {
  return descriptionSlug(prefixOf(entry.kind), entry.slug);
}
