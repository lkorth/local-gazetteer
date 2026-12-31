import { QUESTIONS_PATH, questionPath } from './questions.js';
import type { Routes } from './routes.js';
import { parseEntrySlug } from './slug.js';
import type { Vocabulary } from './vocabulary.js';
import {
  currentArea,
  currentEventCategories,
  currentPlaceType,
  currentTags,
  descriptionSlug,
  findPlaceType,
} from './vocabulary.js';

export const SITEMAP_PATH = '/sitemap.xml';

/** The most addresses that one sitemap file may have. There is no index of several files yet. */
export const MAX_SITEMAP_URLS = 50_000;

/** What a sitemap is made from: only what readers can see. */
export interface SitemapContent {
  /** The wiki pages, without the description pages. `updatedAt` is when an edit was published. */
  pages: readonly { slug: string; updatedAt: string }[];
  /** The storage slugs of the description pages that readers can reach. */
  descriptions: readonly string[];
  /** The values that pages name, each once, as the pages write them. */
  areas: readonly string[];
  placeTypes: readonly string[];
  eventCategories: readonly string[];
  tags: readonly string[];
  /** The photos that everyone may see. */
  photoIds: readonly string[];
  /** The questions whose page search engines may index. */
  questions: readonly { id: string; isOpen: boolean }[];
}

export interface SitemapEntry {
  path: string;
  /** Left out if the site doesn't know when the page at the path last changed. */
  lastmod?: string;
}

/**
 * The addresses that search engines may index: the home page, the listings that have pages or a
 * description, the wiki pages, and the pages of public photos and questions. A listing exists by the same rules
 * as in `renderTarget`, and a test of the server compares the two.
 *
 * Only a wiki page has a date. A listing also changes when a page leaves it, the page of a
 * photo when the pages that show it change, and the list of questions when one closes, and nothing
 * records when.
 */
export function sitemapEntries(
  routes: Routes,
  vocabulary: Vocabulary,
  content: SitemapContent,
): SitemapEntry[] {
  const described = new Set(content.descriptions);
  const listed = (
    prefix: 'areas' | 'types' | 'events' | 'tags',
    used: ReadonlySet<string | undefined>,
    entries: readonly { slug: string }[],
  ) =>
    entries
      .map((entry) => entry.slug)
      .filter((slug) => used.has(slug) || described.has(descriptionSlug(prefix, slug)));

  const areas = listed(
    'areas',
    new Set(content.areas.map((slug) => currentArea(vocabulary, slug)?.slug)),
    vocabulary.areas,
  );
  const types = listed(
    'types',
    new Set(content.placeTypes.map((slug) => currentPlaceType(vocabulary, slug)?.slug)),
    vocabulary.placeTypes,
  );
  // A group also has a listing if one of its types has places or a description page.
  const groupsOfTypes = new Set(types.map((slug) => findPlaceType(vocabulary, slug)?.group));
  const groups = listed('types', groupsOfTypes, vocabulary.groups);
  const events = listed(
    'events',
    new Set(currentEventCategories(vocabulary, content.eventCategories).map((e) => e.slug)),
    vocabulary.eventCategories,
  );
  const tags = listed(
    'tags',
    new Set(currentTags(vocabulary, content.tags).map((t) => t.slug)),
    vocabulary.tags,
  );

  const listings = [
    // An index with nothing in it says nothing, and a new site may not have stored it yet.
    ...(content.pages.length || described.size ? ['/recent'] : []),
    ...(content.questions.some((question) => question.isOpen) ? [QUESTIONS_PATH] : []),
    ...(areas.length ? [routes.targetPath({ kind: 'area-index' })] : []),
    ...areas.map((slug) => routes.targetPath({ kind: 'area', slug })),
    ...(groups.length ? [routes.targetPath({ kind: 'place-type-index' })] : []),
    ...groups.map((slug) => routes.targetPath({ kind: 'group', slug })),
    ...types.map((slug) => routes.targetPath({ kind: 'place-type', slug })),
    ...(events.length ? [routes.targetPath({ kind: 'event-category-index' })] : []),
    ...events.map((slug) => routes.targetPath({ kind: 'event-category', slug })),
    ...(tags.length ? [routes.targetPath({ kind: 'tag-index' })] : []),
    ...tags.map((slug) => routes.targetPath({ kind: 'tag', slug })),
  ];
  return [
    { path: '/' },
    ...listings.map((path) => ({ path })),
    ...content.pages
      .filter(({ slug }) => !parseEntrySlug(slug) && routes.isValidPageSlug(slug))
      .map(({ slug, updatedAt }) => ({ path: routes.pagePath(slug), lastmod: updatedAt })),
    ...content.photoIds.map((id) => ({ path: routes.targetPath({ kind: 'photo', id }) })),
    ...content.questions.map(({ id }) => ({ path: questionPath(id) })),
  ];
}
