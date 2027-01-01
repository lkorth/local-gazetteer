import type { GazetteerConfig } from './config.js';
import type { PageFrontmatter } from './page.js';
import { photoFilePaths, photoIdInPath, photoPath } from './photos.js';
import type { EntryPrefix } from './slug.js';
import { isValidPageSlug as isFreeOfEngineRoutes, isValidSlug, parseEntrySlug } from './slug.js';
import { trimEndOf } from './trim.js';
import type { Vocabulary } from './vocabulary.js';
import { currentSlug, describedEntry, descriptionSlug, findRetired } from './vocabulary.js';
import type { LinkedEntry } from './markdown.js';

/** The area path when the configuration does not set `areaPath`. */
export const DEFAULT_AREA_PATH = 'areas';

/** The places on the map, as GeoJSON. No page slug can hold a slash or a dot. */
const MAP_PLACES_PATH = '/map/places.geojson';

/**
 * A static output the engine renders and stores. Each target has one URL path,
 * one storage key and a set of cache tags used to purge it.
 */
export type RenderTarget =
  | { kind: 'home' }
  | { kind: 'recent' }
  | { kind: 'map-places' }
  /** What the browser shows for a page that it did not keep (decision 0014). */
  | { kind: 'offline' }
  | { kind: 'page'; slug: string }
  | { kind: 'area-index' }
  | { kind: 'area'; slug: string }
  | { kind: 'place-type-index' }
  | { kind: 'group'; slug: string }
  | { kind: 'place-type'; slug: string }
  | { kind: 'event-category-index' }
  | { kind: 'event-category'; slug: string }
  | { kind: 'tag-index' }
  | { kind: 'tag'; slug: string }
  /** The page of a photo (decision 0024). */
  | { kind: 'photo'; id: string };

/** The cache tag of the response at one path. */
export const pathCacheTag = (path: string) => `path:${path}`;

/**
 * The cache tag on every rendered HTML response, and on the files of photos. Purging it clears all of
 * them at once.
 */
export const ALL_HTML_TAG = 'html';

/**
 * The URL space of one instance. Pages live at the site root, so the part that depends on
 * the configuration, the area path, is decided here, in one place.
 */
export class Routes {
  readonly areaPath: string;
  private readonly formerAreaPaths: ReadonlySet<string>;

  constructor(config: Pick<GazetteerConfig, 'areaPath' | 'formerAreaPaths'>) {
    this.areaPath = config.areaPath ?? DEFAULT_AREA_PATH;
    this.formerAreaPaths = new Set(config.formerAreaPaths ?? []);
  }

  /** A slug that an ordinary page can take: valid, with no engine route or area path. */
  isValidPageSlug(slug: string): boolean {
    return isFreeOfEngineRoutes(slug) && slug !== this.areaPath && !this.formerAreaPaths.has(slug);
  }

  /** A slug a page can be stored under: an ordinary page, or a description page. */
  isValidStorageSlug(slug: string): boolean {
    return this.isValidPageSlug(slug) || parseEntrySlug(slug) !== null;
  }

  /**
   * Problems with publishing a page with this frontmatter under this slug. A description
   * page lives at the storage slug of an active entry, such as `areas/old-town`, and only
   * there can a page have `type: description`. Its title is the entry's name, which only
   * the admin pages change.
   */
  checkPage(
    slug: string,
    frontmatter: Pick<PageFrontmatter, 'type' | 'title' | 'tags'>,
    vocabulary: Vocabulary,
  ): string[] {
    const entry = parseEntrySlug(slug);
    if (entry === null) {
      if (!this.isValidPageSlug(slug)) return [`"${slug}" can’t be used as a page name`];
      return frontmatter.type === 'description'
        ? [
            'type description is only for the page of an area, a group, a place type, an event category or a tag',
          ]
        : [];
    }
    const described = describedEntry(vocabulary, slug);
    // Its listing is gone, so a new text shows nowhere.
    const { prefix, slug: name } = entry;
    const retired = described ? undefined : findRetired(vocabulary, prefix, name);
    if (retired) return [`"${retired.name}" is no longer in use, so its page can’t change`];
    if (!described)
      return [
        `"${slug}" names no area, group, place type, event category or approved tag of this site`,
      ];
    const errors: string[] = [];
    if (frontmatter.type !== 'description')
      errors.push(`"${slug}" is a description page, so its type must be description`);
    if (frontmatter.title !== described.entry.name)
      errors.push(
        `the title of this page is the name of what it describes: "${described.entry.name}"`,
      );
    if (prefix === 'tags' && frontmatter.tags.length)
      errors.push('the description page of a tag can’t have tags');
    return errors;
  }

  /**
   * The target that shows the page with this slug. A description page shows above the
   * listing of its entry. Groups and place types share `/types/<slug>`, so a `types/`
   * page maps to a place-type target, which renders either kind.
   */
  pageTarget(slug: string): RenderTarget {
    const entry = parseEntrySlug(slug);
    if (entry?.prefix === 'areas') return { kind: 'area', slug: entry.slug };
    if (entry?.prefix === 'events') return { kind: 'event-category', slug: entry.slug };
    if (entry?.prefix === 'tags') return { kind: 'tag', slug: entry.slug };
    if (entry?.prefix === 'types') return { kind: 'place-type', slug: entry.slug };
    return { kind: 'page', slug };
  }

  /** The canonical URL path of the page with this slug. */
  pagePath(slug: string): string {
    return this.targetPath(this.pageTarget(slug));
  }

  targetPath(target: RenderTarget): string {
    switch (target.kind) {
      case 'home':
        return '/';
      case 'recent':
        return '/recent';
      case 'map-places':
        return MAP_PLACES_PATH;
      case 'offline':
        return '/offline';
      case 'page':
        return `/${target.slug}`;
      case 'area-index':
        return `/${this.areaPath}`;
      case 'area':
        return `/${this.areaPath}/${target.slug}`;
      case 'place-type-index':
        return '/types';
      case 'group':
      case 'place-type':
        return `/types/${target.slug}`;
      case 'event-category-index':
        return '/events';
      case 'event-category':
        return `/events/${target.slug}`;
      case 'tag-index':
        return '/tags';
      case 'tag':
        return `/tags/${target.slug}`;
      case 'photo':
        return photoPath(target.id);
    }
  }

  /**
   * Maps a request path to the target that serves it, or null if no static page lives there.
   * A former area path maps to a target with a different canonical path, and the server
   * redirects it. Top-level slugs belong to ordinary pages only (decision 0010).
   */
  targetFromPath(path: string): RenderTarget | null {
    const clean = path.length > 1 ? trimEndOf(path, '/') : path;
    if (clean === '/') return { kind: 'home' };
    if (clean === '/recent') return { kind: 'recent' };
    if (clean === MAP_PLACES_PATH) return { kind: 'map-places' };
    if (clean === '/offline') return { kind: 'offline' };
    if (clean === '/types') return { kind: 'place-type-index' };
    if (clean === '/events') return { kind: 'event-category-index' };
    if (clean === '/tags') return { kind: 'tag-index' };
    const photoId = photoIdInPath(clean);
    if (photoId !== null) return { kind: 'photo', id: photoId };
    const parts = clean.slice(1).split('/');
    const [first = '', second = ''] = parts;
    if (parts.length === 1) {
      if (this.isAreaPath(first)) return { kind: 'area-index' };
      if (this.isValidPageSlug(first)) return { kind: 'page', slug: first };
      return null;
    }
    if (parts.length === 2 && isValidSlug(second)) {
      if (this.isAreaPath(first)) return { kind: 'area', slug: second };
      // Groups and place types share this path, and the vocabulary keeps their slugs apart.
      // A group's listing is stored under the same key, so serving it needs no difference.
      if (first === 'types') return { kind: 'place-type', slug: second };
      if (first === 'events') return { kind: 'event-category', slug: second };
      if (first === 'tags') return { kind: 'tag', slug: second };
    }
    return null;
  }

  /**
   * For the listing of a retired entry: the path of the entry that replaces it, or null.
   * The listing's URL then redirects there.
   */
  replacementPath(target: RenderTarget, vocabulary: Vocabulary): string | null {
    const prefix = entryPrefixOf(target);
    if (prefix === null || !('slug' in target)) return null;
    const current = currentSlug(vocabulary, prefix, target.slug);
    return current === undefined || current === target.slug
      ? null
      : this.pagePath(descriptionSlug(prefix, current));
  }

  /** The storage slug of the description page that a listing shows, or null for other targets. */
  descriptionSlugOf(target: RenderTarget): string | null {
    const prefix = entryPrefixOf(target);
    return prefix === null || !('slug' in target) ? null : descriptionSlug(prefix, target.slug);
  }

  /** Storage key for the rendered HTML, for example `html/index.html` or `html/types/park.html`. */
  targetKey(target: RenderTarget): string {
    const path = this.targetPath(target);
    return `html${path === '/' ? '/index' : path}.html`;
  }

  /**
   * The cache tags of the page, which are also the ones to purge after it changed. The files of a
   * photo go with its page, so a photo that was removed is gone everywhere.
   */
  targetCacheTags(target: RenderTarget): string[] {
    const paths = [
      this.targetPath(target),
      ...(target.kind === 'photo' ? photoFilePaths(target.id) : []),
    ];
    return [ALL_HTML_TAG, ...paths.map(pathCacheTag)];
  }

  /** Removes targets that share a storage key, keeping the first. */
  dedupeTargets(targets: readonly RenderTarget[]): RenderTarget[] {
    const seen = new Set<string>();
    return targets.filter((target) => {
      const key = this.targetKey(target);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  /** The kind of entry whose list has the addresses below this one, as in `/types/park`, or null. */
  entryPrefixIn(path: string): EntryPrefix | null {
    const [, first = '', ...rest] = path.split('/');
    if (!rest.length) return null;
    if (this.isAreaPath(first)) return 'areas';
    return first === 'types' || first === 'events' || first === 'tags' ? first : null;
  }

  private isAreaPath(segment: string): boolean {
    return segment === this.areaPath || this.formerAreaPaths.has(segment);
  }
}

function entryPrefixOf(target: RenderTarget): EntryPrefix | null {
  if (target.kind === 'area') return 'areas';
  if (target.kind === 'event-category') return 'events';
  if (target.kind === 'tag') return 'tags';
  return target.kind === 'group' || target.kind === 'place-type' ? 'types' : null;
}

const routesByConfig = new WeakMap<object, Routes>();

/** The routes of a configuration, built once per configuration object. */
export function routesFor(config: GazetteerConfig): Routes {
  let routes = routesByConfig.get(config);
  if (!routes) routesByConfig.set(config, (routes = new Routes(config)));
  return routes;
}

/**
 * The lookup `renderMarkdown` needs for wiki links to entries: the entry's real path and its
 * name, or undefined for an unknown entry. A link to a retired entry leads to its
 * replacement, and to nothing if it has none.
 */
export function linkedEntries(
  routes: Routes,
  vocabulary: Vocabulary,
): (storageSlug: string) => LinkedEntry | undefined {
  return (storageSlug) => {
    const parsed = parseEntrySlug(storageSlug);
    const current = parsed && currentSlug(vocabulary, parsed.prefix, parsed.slug);
    if (!parsed || !current) return undefined;
    const currentStorageSlug = descriptionSlug(parsed.prefix, current);
    const described = describedEntry(vocabulary, currentStorageSlug);
    return described && { path: routes.pagePath(currentStorageSlug), name: described.entry.name };
  };
}
