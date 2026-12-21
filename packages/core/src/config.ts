import { DEFAULT_AREA_PATH } from './routes.js';
import { isValidSlug, RESERVED_SLUGS } from './slug.js';

/**
 * Everything locality specific reaches the engine through this configuration.
 * An instance repo exports one from `gazetteer.config.ts` with `defineConfig`.
 */
export interface GazetteerConfig {
  site: SiteConfig;
  locality: LocalityConfig;
  map: MapConfig;
  /**
   * The areas inside the locality, such as neighborhoods, wards or hamlets. Can be empty.
   * Each area has a listing page. Its text comes from the wiki page with the same slug,
   * which `rebuildAll` creates, empty, for a new area.
   */
  areas: readonly AreaConfig[];
  /**
   * The first URL segment of area pages: "neighborhoods" gives `/neighborhoods/old-town`.
   * Defaults to `DEFAULT_AREA_PATH`. No page can use it as a slug.
   */
  areaPath?: string;
  /** Earlier values of `areaPath`. They stay reserved and redirect to the current path. */
  formerAreaPaths?: readonly string[];
  /** The taxonomy for `place` pages, such as `restaurant` or `park`. */
  placeTypes: readonly TaxonomyEntry[];
  /** The taxonomy for event categories, used by calendar feeds. */
  eventCategories: readonly TaxonomyEntry[];
  geoGate: GeoGateConfig;
  moderation: ModerationConfig;
  /** Display labels. The engine never hard-codes words like "neighborhood" or "ward" in the UI. */
  labels: LabelsConfig;
}

export interface SiteConfig {
  /** For example "The Anytown Gazetteer". */
  name: string;
  /** Canonical origin with no trailing slash, for example "https://anytown.example". */
  origin: string;
  /** BCP 47 language tag, for example "en-US". */
  language: string;
  /** IANA time zone of the locality, for example "America/New_York". */
  timeZone: string;
  description?: string;
  /**
   * The license that contributed content is published under, shown in the footer.
   * The engine's own code is MIT. Content is the instance's choice: CC BY-SA 4.0 is the
   * Wikipedia convention.
   */
  contentLicense?: { name: string; url: string };
}

export interface LocalityConfig {
  name: string;
  /** Free text: "village", "township", "county", "region" and so on. */
  kind: string;
  /** How the locality is named in a sentence, for example "the Village of Anytown". */
  label: string;
}

export interface LatLng {
  lat: number;
  lng: number;
}

export interface MapConfig {
  center: LatLng;
  zoom: number;
  /** South-west and north-east corners. */
  bounds: { sw: LatLng; ne: LatLng };
}

export interface AreaConfig {
  /** Also the slug of the area's wiki page. */
  slug: string;
  name: string;
}

export interface TaxonomyEntry {
  slug: string;
  /** Singular display name, for example "Restaurant". */
  name: string;
  /** Plural display name, for example "Restaurants". Defaults to `name` + "s". */
  plural?: string;
}

export interface GeoGateConfig {
  /**
   * ISO 3166-2 subdivision codes (Cloudflare `request.cf.regionCode` with country prefix),
   * for example "US-XX". Visitors from these regions sign up without extra steps.
   * An empty list turns the gate off.
   */
  allowedRegions: readonly string[];
}

export interface ModerationConfig {
  /** Number of published edits after which a new account becomes trusted automatically. */
  editsUntilTrusted: number;
}

export interface LabelsConfig {
  /** What the instance calls one area, for example "Neighborhood" or "Ward". */
  area: string;
  areas: string;
}

/** Identity function that gives instance repos type checking and editor completion. */
export function defineConfig(config: GazetteerConfig): GazetteerConfig {
  return config;
}

/** Returns a list of human-readable problems. An empty list means the config is valid. */
export function validateConfig(config: GazetteerConfig): string[] {
  const problems: string[] = [];

  if (!isValidOrigin(config.site.origin)) {
    problems.push(`site.origin must be an https origin with no path, got "${config.site.origin}"`);
  }
  if (config.site.contentLicense && !/^https:\/\//.test(config.site.contentLicense.url)) {
    problems.push('site.contentLicense.url must be an https URL');
  }
  if (!isValidTimeZone(config.site.timeZone)) {
    problems.push(`site.timeZone is not a known IANA time zone: "${config.site.timeZone}"`);
  }

  const { center, bounds, zoom } = config.map;
  for (const [name, point] of [
    ['map.center', center],
    ['map.bounds.sw', bounds.sw],
    ['map.bounds.ne', bounds.ne],
  ] as const) {
    if (!isValidLatLng(point)) problems.push(`${name} is not a valid latitude and longitude`);
  }
  if (bounds.sw.lat >= bounds.ne.lat || bounds.sw.lng >= bounds.ne.lng) {
    problems.push('map.bounds.sw must be south-west of map.bounds.ne');
  } else if (!isInsideBounds(center, bounds)) {
    problems.push('map.center must be inside map.bounds');
  }
  if (!Number.isFinite(zoom) || zoom < 0 || zoom > 22) {
    problems.push('map.zoom must be between 0 and 22');
  }

  checkSlugList(problems, 'areas', config.areas);
  for (const area of config.areas) {
    // The name is also the title of the area's page, which page validation trims.
    if (!area.name.trim() || area.name !== area.name.trim())
      problems.push(`areas: "${area.slug}" needs a name with no space at either end`);
  }
  checkAreaPaths(problems, config);
  checkSlugList(problems, 'placeTypes', config.placeTypes);
  checkSlugList(problems, 'eventCategories', config.eventCategories);

  for (const region of config.geoGate.allowedRegions) {
    if (!/^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(region)) {
      problems.push(`geoGate.allowedRegions entry "${region}" is not an ISO 3166-2 code`);
    }
  }
  if (
    !Number.isInteger(config.moderation.editsUntilTrusted) ||
    config.moderation.editsUntilTrusted < 0
  ) {
    problems.push('moderation.editsUntilTrusted must be a whole number of zero or more');
  }

  return problems;
}

export function isValidLatLng(point: LatLng): boolean {
  return (
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lng) &&
    point.lat >= -90 &&
    point.lat <= 90 &&
    point.lng >= -180 &&
    point.lng <= 180
  );
}

export function isInsideBounds(point: LatLng, bounds: MapConfig['bounds']): boolean {
  return (
    point.lat >= bounds.sw.lat &&
    point.lat <= bounds.ne.lat &&
    point.lng >= bounds.sw.lng &&
    point.lng <= bounds.ne.lng
  );
}

export function pluralName(entry: TaxonomyEntry): string {
  return entry.plural ?? `${entry.name}s`;
}

/** An https origin with nothing after the host, or http://localhost for development. */
function isValidOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const local = url.protocol === 'http:' && url.hostname === 'localhost';
  return (url.protocol === 'https:' || local) && url.origin === value;
}

function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

function checkSlugList(
  problems: string[],
  name: string,
  entries: readonly { slug: string }[],
): void {
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!isValidSlug(entry.slug)) problems.push(`${name}: "${entry.slug}" is not a valid slug`);
    if (seen.has(entry.slug)) problems.push(`${name}: "${entry.slug}" appears more than once`);
    seen.add(entry.slug);
  }
}

/**
 * The area path, the former area paths and the area slugs share the root of the URL space
 * with pages and the engine's own routes, so none of them may collide.
 */
function checkAreaPaths(problems: string[], config: GazetteerConfig): void {
  const areaPath = config.areaPath ?? DEFAULT_AREA_PATH;
  const former = config.formerAreaPaths ?? [];
  const areaSlugs = new Set(config.areas.map((a) => a.slug));
  const owned = (value: string) => RESERVED_SLUGS.has(value) || areaSlugs.has(value);

  if (!isValidSlug(areaPath)) problems.push(`areaPath "${areaPath}" is not a valid slug`);
  else if (owned(areaPath))
    problems.push(`areaPath "${areaPath}" is already used by the engine or by an area`);

  const seen = new Set<string>();
  for (const path of former) {
    if (!isValidSlug(path)) problems.push(`formerAreaPaths: "${path}" is not a valid slug`);
    else if (path === areaPath || seen.has(path))
      problems.push(`formerAreaPaths: "${path}" appears more than once or equals areaPath`);
    else if (owned(path))
      problems.push(`formerAreaPaths: "${path}" is already used by the engine or by an area`);
    seen.add(path);
  }

  for (const slug of areaSlugs) {
    if (RESERVED_SLUGS.has(slug)) problems.push(`areas: "${slug}" is reserved by the engine`);
  }
}
