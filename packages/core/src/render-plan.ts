import type { PageFrontmatter } from './page.js';
import type { RenderTarget, Routes } from './routes.js';
import type { Vocabulary } from './vocabulary.js';
import { findPlaceType } from './vocabulary.js';

export interface PageChange {
  slug: string;
  /** Frontmatter of the previously published revision, or null if the page is new. */
  before: PageFrontmatter | null;
  after: PageFrontmatter;
  /** Pages the previous revision linked to. */
  linksBefore: readonly string[];
  /** Pages the new revision links to. */
  linksAfter: readonly string[];
  /** Pages that link to this page, whether or not it existed before. */
  linkedFrom: readonly string[];
}

/**
 * Decides which static outputs a published change makes stale. This is the heart of
 * render-on-write: render exactly these targets, then purge their cache tags.
 */
export function planRender(
  routes: Routes,
  vocabulary: Vocabulary,
  change: PageChange,
): RenderTarget[] {
  const { before, after } = change;
  // An area's own page shows on the area target, so it maps there.
  const page = (slug: string) => routes.pageTarget(slug);
  const targets: RenderTarget[] = [page(change.slug), { kind: 'home' }, { kind: 'recent' }];

  const areas = new Set([before?.area, after.area].filter(isString));
  for (const slug of areas) targets.push({ kind: 'area', slug });

  const placeTypes = new Set([before?.placeType, after.placeType].filter(isString));
  for (const slug of placeTypes) {
    targets.push({ kind: 'place-type', slug });
    // A group's listing shows the places of all its types.
    const group = findPlaceType(vocabulary, slug)?.group;
    if (group) targets.push({ kind: 'group', slug: group });
  }

  for (const slug of new Set([...(before?.tags ?? []), ...after.tags]))
    targets.push({ kind: 'tag', slug });

  const isNew = before === null;
  // The area index counts the pages in each area and shows each area page's summary.
  if (isNew || before.area !== after.area || after.type === 'area' || before.type === 'area')
    targets.push({ kind: 'area-index' });
  if (isNew || before.placeType !== after.placeType) targets.push({ kind: 'place-type-index' });

  // A new page turns red links on other pages blue.
  if (isNew) for (const slug of change.linkedFrom) targets.push(page(slug));

  // Pages that gained or lost a link from this page show a changed backlink list.
  // A title change also changes how this page appears in every backlink list.
  const titleChanged = !isNew && before.title !== after.title;
  const linksBefore = new Set(change.linksBefore);
  const linksAfter = new Set(change.linksAfter);
  for (const slug of new Set([...linksBefore, ...linksAfter])) {
    if (titleChanged || linksBefore.has(slug) !== linksAfter.has(slug)) targets.push(page(slug));
  }

  return routes.dedupeTargets(targets);
}

function isString(value: string | undefined): value is string {
  return typeof value === 'string';
}
