import type { GazetteerConfig } from './config.js';
import type { PageFrontmatter } from './page.js';
import { isValidPageSlug as isFreeOfEngineRoutes, isValidSlug } from './slug.js';

/** The area path when the configuration does not set `areaPath`. */
export const DEFAULT_AREA_PATH = 'areas';

/**
 * A static output the engine renders and stores. Each target has one URL path,
 * one storage key and a set of cache tags used to purge it.
 */
export type RenderTarget =
  | { kind: 'home' }
  | { kind: 'recent' }
  | { kind: 'page'; slug: string }
  | { kind: 'area-index' }
  | { kind: 'area'; slug: string }
  | { kind: 'place-type-index' }
  | { kind: 'group'; slug: string }
  | { kind: 'place-type'; slug: string }
  | { kind: 'tag'; slug: string };

/** The cache tag on every rendered HTML response. Purging it clears all HTML at once. */
export const ALL_HTML_TAG = 'html';

/**
 * The URL space of one instance. Pages live at the site root, so the parts that depend on
 * the configuration (the area path and the area slugs) are decided here, in one place.
 */
export class Routes {
  readonly areaPath: string;
  private readonly formerAreaPaths: ReadonlySet<string>;
  /** Area slug to area name. */
  private readonly areaNames: ReadonlyMap<string, string>;

  constructor(config: Pick<GazetteerConfig, 'areas' | 'areaPath' | 'formerAreaPaths'>) {
    this.areaPath = config.areaPath ?? DEFAULT_AREA_PATH;
    this.formerAreaPaths = new Set(config.formerAreaPaths ?? []);
    this.areaNames = new Map(config.areas.map((a) => [a.slug, a.name]));
  }

  /** True if `slug` names a configured area. That slug is also the area's wiki page. */
  isAreaSlug(slug: string): boolean {
    return this.areaNames.has(slug);
  }

  /** A slug that a page can take: valid, and not used by an engine route or the area path. */
  isValidPageSlug(slug: string): boolean {
    return isFreeOfEngineRoutes(slug) && slug !== this.areaPath && !this.formerAreaPaths.has(slug);
  }

  /**
   * Problems with publishing a page with this frontmatter under this slug. An area's slug
   * holds that area's wiki page, and only there can a page have `type: area`. The title of
   * an area page is the area's name, which only the configuration changes.
   */
  checkPage(slug: string, frontmatter: Pick<PageFrontmatter, 'type' | 'title'>): string[] {
    if (!this.isValidPageSlug(slug)) return [`"${slug}" cannot be used as a page name`];
    const name = this.areaNames.get(slug);
    if (name === undefined) {
      return frontmatter.type === 'area'
        ? ['type area is only for the page of an area in the configuration']
        : [];
    }
    const errors: string[] = [];
    if (frontmatter.type !== 'area')
      errors.push(`"${slug}" is the page of an area, so its type must be area`);
    if (frontmatter.title !== name)
      errors.push(`the title of an area page is the area's name in the configuration: "${name}"`);
    return errors;
  }

  /** The target that shows the page with this slug. An area's page shows on the area. */
  pageTarget(slug: string): RenderTarget {
    return this.isAreaSlug(slug) ? { kind: 'area', slug } : { kind: 'page', slug };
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
      case 'tag':
        return `/tags/${target.slug}`;
    }
  }

  /**
   * Maps a request path to the target that serves it, or null if no static page lives there.
   * Some paths map to a target with a different canonical path: a former area path, and an
   * area's slug at the root. The server redirects those.
   */
  targetFromPath(path: string): RenderTarget | null {
    const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
    if (clean === '/') return { kind: 'home' };
    if (clean === '/recent') return { kind: 'recent' };
    if (clean === '/types') return { kind: 'place-type-index' };
    const parts = clean.slice(1).split('/');
    const [first = '', second = ''] = parts;
    if (parts.length === 1) {
      if (this.isAreaPath(first)) return { kind: 'area-index' };
      if (this.isAreaSlug(first)) return { kind: 'area', slug: first };
      if (this.isValidPageSlug(first)) return { kind: 'page', slug: first };
      return null;
    }
    if (parts.length === 2 && isValidSlug(second)) {
      if (this.isAreaPath(first)) return { kind: 'area', slug: second };
      // Groups and place types share this path, and the vocabulary keeps their slugs apart.
      // A group's listing is stored under the same key, so serving it needs no difference.
      if (first === 'types') return { kind: 'place-type', slug: second };
      if (first === 'tags') return { kind: 'tag', slug: second };
    }
    return null;
  }

  /** Storage key for the rendered HTML, for example `html/index.html` or `html/types/park.html`. */
  targetKey(target: RenderTarget): string {
    const path = this.targetPath(target);
    return `html${path === '/' ? '/index' : path}.html`;
  }

  targetCacheTags(target: RenderTarget): string[] {
    return [ALL_HTML_TAG, `path:${this.targetPath(target)}`];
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

  private isAreaPath(segment: string): boolean {
    return segment === this.areaPath || this.formerAreaPaths.has(segment);
  }
}

const routesByConfig = new WeakMap<object, Routes>();

/** The routes of a configuration, built once per configuration object. */
export function routesFor(config: GazetteerConfig): Routes {
  let routes = routesByConfig.get(config);
  if (!routes) routesByConfig.set(config, (routes = new Routes(config)));
  return routes;
}
