import type { PageFrontmatter, PageSummary } from './page.js';
import { isOnMap, mapKind, placeTypeSlugs } from './page.js';
import type { RenderTarget, Routes } from './routes.js';
import { parseEntrySlug } from './slug.js';
import type { Vocabulary } from './vocabulary.js';
import {
  currentArea,
  currentEventCategories,
  currentPlaceType,
  currentPlaceTypes,
  currentSlug,
  currentTags,
  descriptionSlug,
  findGroup,
  findPlaceType,
  placeTypesOfGroup,
  prefixOf,
} from './vocabulary.js';
import { pluralName } from './config.js';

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
  /** The public photos of the previous revision, the main one included. */
  photosBefore: readonly string[];
  /** The public photos of the new revision, the main one included. */
  photosAfter: readonly string[];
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
  const page = (slug: string) => shownOn(routes, vocabulary, slug);
  const targets: RenderTarget[] = [page(change.slug), { kind: 'home' }, { kind: 'recent' }];

  const areas = new Set([before?.area, after.area].filter(isString));
  for (const slug of areas)
    targets.push({ kind: 'area', slug: currentSlug(vocabulary, 'areas', slug) ?? slug });

  const typesBefore = before ? placeTypeSlugs(before) : [];
  const typesAfter = placeTypeSlugs(after);
  for (const slug of new Set([...typesBefore, ...typesAfter])) {
    const placeType = currentPlaceType(vocabulary, slug);
    targets.push({ kind: 'place-type', slug: placeType?.slug ?? slug });
    // A group's listing shows the places of all its types.
    const group = placeType?.group;
    if (group) targets.push({ kind: 'group', slug: group });
  }

  const eventsBefore = before?.eventCategories ?? [];
  const eventsAfter = after.eventCategories ?? [];
  for (const { slug } of currentEventCategories(vocabulary, [...eventsBefore, ...eventsAfter]))
    targets.push({ kind: 'event-category', slug });

  targets.push(...tagTargets(vocabulary, [...(before?.tags ?? []), ...after.tags]));

  const isNew = before === null;
  // A new page writes the file even without a location, so a new site has one from the start.
  if (isNew || onMap(vocabulary, before) !== onMap(vocabulary, after))
    targets.push({ kind: 'map-places' });
  // It never changes with a page, but a new site needs it before its first full rebuild.
  if (isNew) targets.push({ kind: 'offline' });
  // An index counts the pages of each entry, shows each entry's summary, and lists an entry
  // once its description page exists. A group's listing links its listed place types too.
  const described = parseEntrySlug(change.slug);
  if (isNew || before.area !== after.area || described?.prefix === 'areas')
    targets.push({ kind: 'area-index' });
  if (isNew || typesBefore.join() !== typesAfter.join() || described?.prefix === 'types')
    targets.push({ kind: 'place-type-index' });
  // Slugs hold no comma, so the joined text is equal only for the same slugs.
  if (isNew || eventsBefore.join() !== eventsAfter.join() || described?.prefix === 'events')
    targets.push({ kind: 'event-category-index' });
  if ((before?.tags ?? []).join() !== after.tags.join() || described?.prefix === 'tags')
    targets.push({ kind: 'tag-index' });
  if (described?.prefix === 'types') {
    const group = findPlaceType(vocabulary, described.slug)?.group;
    if (group) targets.push({ kind: 'group', slug: group });
  }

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
  // The page of a photo lists the pages that show it.
  const photosBefore = new Set(change.photosBefore);
  const photosAfter = new Set(change.photosAfter);
  for (const id of new Set([...photosBefore, ...photosAfter]))
    if (titleChanged || photosBefore.has(id) !== photosAfter.has(id))
      targets.push({ kind: 'photo', id });

  return routes.dedupeTargets(targets);
}

/**
 * The target that shows the page with this storage slug. A description page shows on its
 * entry's listing. A link to a retired entry is a backlink of the entry that replaces it.
 */
function shownOn(routes: Routes, vocabulary: Vocabulary, slug: string): RenderTarget {
  const entry = parseEntrySlug(slug);
  if (!entry) return routes.pageTarget(slug);
  const current = currentSlug(vocabulary, entry.prefix, entry.slug) ?? entry.slug;
  return routes.pageTarget(descriptionSlug(entry.prefix, current));
}

/**
 * The listings of the tags with these slugs. An alias counts for the tag it stands for. A
 * tag that is not approved has no listing.
 */
function tagTargets(vocabulary: Vocabulary, slugs: readonly string[]): RenderTarget[] {
  return currentTags(vocabulary, slugs).map(({ slug }) => ({ kind: 'tag', slug }));
}

/** Every static output of the site. */
export function allTargets(
  routes: Routes,
  vocabulary: Vocabulary,
  pages: readonly { slug: string }[],
  /** The photos that have a public page, removed ones included. */
  photoIds: readonly string[],
): RenderTarget[] {
  // A retired entry with a replacement keeps its URL, as a redirect.
  const redirects = (vocabulary.retired ?? []).filter((e) => e.replacement !== undefined);
  return routes.dedupeTargets([
    { kind: 'home' },
    { kind: 'recent' },
    { kind: 'map-places' },
    { kind: 'offline' },
    { kind: 'area-index' },
    { kind: 'place-type-index' },
    { kind: 'event-category-index' },
    { kind: 'tag-index' },
    ...vocabulary.areas.map((a) => ({ kind: 'area' as const, slug: a.slug })),
    ...vocabulary.groups.map((g) => ({ kind: 'group' as const, slug: g.slug })),
    ...vocabulary.placeTypes.map((t) => ({ kind: 'place-type' as const, slug: t.slug })),
    ...vocabulary.eventCategories.map((e) => ({
      kind: 'event-category' as const,
      slug: e.slug,
    })),
    ...redirects.map((e) => ({ kind: e.kind, slug: e.slug })),
    ...vocabulary.tags.map((t) => ({ kind: 'tag' as const, slug: t.slug })),
    ...pages.map((p) => routes.pageTarget(p.slug)),
    ...photoIds.map((id) => ({ kind: 'photo' as const, id })),
  ]);
}

/**
 * The outputs that show the names of authors, which a new display name makes stale. A list on
 * another page that names authors belongs here too. `photoIds` has the public photos that name this
 * person as their maker, and `pages` the slugs of the pages with one of them.
 */
export function planNameRender(
  routes: Routes,
  photoIds: readonly string[],
  pages: readonly string[],
): RenderTarget[] {
  return routes.dedupeTargets([
    { kind: 'home' },
    { kind: 'recent' },
    ...photoIds.map((id) => ({ kind: 'photo' as const, id })),
    ...pages.map((slug) => routes.pageTarget(slug)),
  ]);
}

/**
 * The outputs that a change of a photo makes stale, such as a decision of a moderator. `pages` has
 * the slugs of the pages with the photo. The page of the photo comes first, because its purge takes
 * the files of the photo off the edge too, if the request of the change did not get to that.
 */
export function planPhotoRender(
  routes: Routes,
  id: string,
  pages: readonly string[],
): RenderTarget[] {
  return routes.dedupeTargets([
    { kind: 'photo', id },
    ...pages.map((slug) => routes.pageTarget(slug)),
  ]);
}

/** What the database knows about the page and the links of one entry. */
export interface EntryPages {
  /** Pages that link to the entry. */
  linkedFrom: readonly string[];
  /** Pages that the entry's description page links to. Empty without such a page. */
  linksTo: readonly string[];
  /** Tags of the entry's description page. */
  tags: readonly string[];
  /** The public photos of the entry's description page. */
  photos: readonly string[];
}

export interface VocabularyDiff {
  before: Vocabulary;
  after: Vocabulary;
  /** Every page that readers can reach. */
  pages: readonly PageSummary[];
  /** The photos that have a public page, removed ones included. */
  photoIds: readonly string[];
  /** For each storage slug that `relabeledEntries` returns. */
  entries: ReadonlyMap<string, EntryPages>;
}

/**
 * Storage slugs, such as `types/cafe`, that show another name or lead to another entry after
 * the change: entries that are new, renamed, retired or back in use. If an entry changed,
 * the retired entries that it replaces changed too.
 */
export function relabeledEntries(before: Vocabulary, after: Vocabulary): string[] {
  return entrySlugs(before, after).filter((s) => label(before, s) !== label(after, s));
}

/**
 * Decides which static outputs a change of the vocabulary makes stale: the listings and
 * indexes that it touches, then every page that shows a changed name. The listings come
 * first, because the caller can render the targets in more than one part.
 */
export function planVocabularyRender(routes: Routes, diff: VocabularyDiff): RenderTarget[] {
  const { before, after, pages } = diff;
  const targets: RenderTarget[] = [];
  const both = [before, after];
  const relabeled = relabeledEntries(before, after);
  const listings = entrySlugs(before, after).filter(
    (s) => listingView(before, s) !== listingView(after, s),
  );
  for (const storageSlug of listings) {
    targets.push(routes.pageTarget(storageSlug));
    for (const vocabulary of both) {
      targets.push(shownOn(routes, vocabulary, storageSlug));
      const entry = parseEntrySlug(storageSlug);
      const group = entry?.prefix === 'types' && currentPlaceType(vocabulary, entry.slug)?.group;
      if (group) targets.push({ kind: 'group', slug: group });
    }
  }
  // A group lists its place types in order.
  const typeOrder = (v: Vocabulary, group: string) =>
    placeTypesOfGroup(v, group)
      .map((t) => t.slug)
      .join();
  for (const { slug } of after.groups)
    if (typeOrder(before, slug) !== typeOrder(after, slug)) targets.push({ kind: 'group', slug });

  const order = (entries: readonly { slug: string }[]) => entries.map((e) => e.slug).join();
  const changed = (prefix: string) => listings.some((s) => s.startsWith(`${prefix}/`));
  const areasChanged = changed('areas') || order(before.areas) !== order(after.areas);
  const typesChanged =
    changed('types') ||
    order(before.groups) !== order(after.groups) ||
    order(before.placeTypes) !== order(after.placeTypes);
  const eventsChanged =
    changed('events') || order(before.eventCategories) !== order(after.eventCategories);
  if (areasChanged) targets.push({ kind: 'area-index' });
  if (typesChanged) targets.push({ kind: 'place-type-index' });
  if (eventsChanged) targets.push({ kind: 'event-category-index' });
  // A tagged description page counts in the index only while its entry is in use.
  if (changed('tags') || relabeled.some((s) => diff.entries.get(s)?.tags.length))
    targets.push({ kind: 'tag-index' });
  // The title of a description page is the entry's name, and both lists of recent changes
  // show it.
  if (areasChanged || typesChanged || eventsChanged || relabeled.length)
    targets.push({ kind: 'home' });
  if (relabeled.length) targets.push({ kind: 'recent' });

  // A type with no symbol shows a dot. A page with no type can show nothing, so they differ.
  const symbol = (v: Vocabulary, page: PageSummary) => {
    const type = currentPlaceType(v, page.placeType);
    return type && (type.symbol ?? 'dot');
  };
  // The lists of places, areas and tags name the area and the primary place type of each page.
  const inRow = (v: Vocabulary, page: PageSummary) =>
    JSON.stringify([currentArea(v, page.area)?.name, currentPlaceType(v, page.placeType)?.name]);
  const slugs = new Set(relabeled);
  for (const page of pages) {
    const names = [
      page.area && descriptionSlug('areas', page.area),
      ...placeTypeSlugs(page).map((slug) => descriptionSlug('types', slug)),
      ...(page.eventCategories ?? []).map((slug) => descriptionSlug('events', slug)),
      ...page.tags.map((slug) => descriptionSlug('tags', slug)),
    ];
    // The structured data of a place holds the Schema.org type of its primary place type.
    const [typeBefore, typeAfter] = both.map(
      (v) => currentPlaceType(v, page.placeType)?.schemaType,
    );
    if (typeBefore !== typeAfter || names.some((s) => s && slugs.has(s)))
      targets.push(routes.pageTarget(page.slug));
    if (onMap(before, page) !== onMap(after, page)) targets.push({ kind: 'map-places' });
    if (inRow(before, page) !== inRow(after, page)) targets.push(...listingsOf(after, page));
    // The page and every listing with the page show the symbol of its primary place type.
    if (symbol(before, page) !== symbol(after, page))
      targets.push(routes.pageTarget(page.slug), ...listingsOf(after, page));
  }
  for (const storageSlug of relabeled) {
    const entry = diff.entries.get(storageSlug);
    // Pages it links to show the title of its description page in their backlinks.
    for (const slug of [...(entry?.linkedFrom ?? []), ...(entry?.linksTo ?? [])])
      targets.push(shownOn(routes, after, slug));
    targets.push(...tagTargets(after, entry?.tags ?? []));
    // The page of a photo lists the description page while readers can reach it.
    for (const id of entry?.photos ?? []) targets.push({ kind: 'photo', id });
  }
  // The navigation of every page links to the areas only if the site has some. The targets
  // above stay in the plan, because they include listings that are gone now.
  if (before.areas.length > 0 !== after.areas.length > 0)
    targets.push(...allTargets(routes, after, pages, diff.photoIds));
  return routes.dedupeTargets(targets);
}

/**
 * What the map shows for a page, or an empty string if the page is not on it. The slug never
 * changes, so it is left out. `renderMapPlaces` in the render package writes the same fields.
 */
function onMap(vocabulary: Vocabulary, page: PageFrontmatter | PageSummary | null): string {
  if (!page || !isOnMap(page)) return '';
  const type = currentPlaceType(vocabulary, page.placeType);
  const { title, summary, location } = page;
  return JSON.stringify([
    title,
    summary,
    location.lat,
    location.lng,
    type?.name,
    type?.symbol,
    mapKind(page),
  ]);
}

/** The listings that show a row for the page. */
function listingsOf(vocabulary: Vocabulary, page: PageSummary): RenderTarget[] {
  const area = currentArea(vocabulary, page.area);
  return [
    ...(area ? [{ kind: 'area' as const, slug: area.slug }] : []),
    ...currentPlaceTypes(vocabulary, page).flatMap(({ slug, group }) => [
      { kind: 'place-type' as const, slug },
      { kind: 'group' as const, slug: group },
    ]),
    ...tagTargets(vocabulary, page.tags),
  ];
}

/** The storage slug of every entry in either vocabulary, active or retired. */
function entrySlugs(...vocabularies: readonly Vocabulary[]): string[] {
  const slugs = vocabularies.flatMap((v) => [
    ...v.areas.map((e) => descriptionSlug('areas', e.slug)),
    ...[...v.groups, ...v.placeTypes].map((e) => descriptionSlug('types', e.slug)),
    ...v.eventCategories.map((e) => descriptionSlug('events', e.slug)),
    ...v.tags.map((e) => descriptionSlug('tags', e.slug)),
    ...(v.retired ?? []).map((e) => descriptionSlug(prefixOf(e.kind), e.slug)),
  ]);
  return [...new Set(slugs)];
}

/** What a page that names the entry shows: the entry it leads to, and that entry's name. */
function label(vocabulary: Vocabulary, storageSlug: string): string {
  const { current, entry } = shownEntry(vocabulary, storageSlug);
  return JSON.stringify([current, entry?.name]);
}

/** What the listing of the entry shows from the vocabulary, with its group. */
function listingView(vocabulary: Vocabulary, storageSlug: string): string {
  const { current, entry, group } = shownEntry(vocabulary, storageSlug);
  const parent = findGroup(vocabulary, group);
  return JSON.stringify([
    current,
    entry && [entry.name, pluralName(entry), 'symbol' in entry && entry.symbol],
    parent && [parent.slug, pluralName(parent)],
  ]);
}

function shownEntry(vocabulary: Vocabulary, storageSlug: string) {
  const parsed = parseEntrySlug(storageSlug);
  if (!parsed) return {};
  const { prefix, slug } = parsed;
  const current = currentSlug(vocabulary, prefix, slug);
  if (prefix === 'areas') return { current, entry: currentArea(vocabulary, slug) };
  if (prefix === 'events') return { current, entry: currentEventCategories(vocabulary, [slug])[0] };
  if (prefix === 'tags') return { current, entry: currentTags(vocabulary, [slug])[0] };
  const placeType = currentPlaceType(vocabulary, slug);
  const entry = placeType ?? findGroup(vocabulary, current);
  return { current, entry, group: placeType?.group };
}

function isString(value: string | undefined): value is string {
  return typeof value === 'string';
}
