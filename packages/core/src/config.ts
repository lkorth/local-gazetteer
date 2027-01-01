import type { GeoGateConfig } from './geo-gate.js';
import { checkGeoGate } from './geo-gate.js';
import { normalizeEmail } from './auth.js';
import type { Reporters } from './reports.js';
import { REPORTERS } from './reports.js';
import { DEFAULT_AREA_PATH, Routes } from './routes.js';
import { isValidSlug, RESERVED_SLUGS } from './slug.js';

/**
 * Everything locality specific reaches the engine through this configuration.
 * An instance repo exports one from `gazetteer.config.ts` with `defineConfig`.
 */
export interface GazetteerConfig {
  site: SiteConfig;
  locality: LocalityConfig;
  map: MapConfig;
  /** What the addresses of the places have in common. */
  address?: AddressConfig;
  /**
   * The first URL segment of area pages: "neighborhoods" gives `/neighborhoods/old-town`.
   * Defaults to `DEFAULT_AREA_PATH`. No page can use it as a slug.
   */
  areaPath?: string;
  /** Earlier values of `areaPath`. They stay reserved and redirect to the current path. */
  formerAreaPaths?: readonly string[];
  /** Limits by location, for reading and for editing. Without it, there are none. */
  geoGate?: GeoGateConfig;
  /**
   * Whether the scheduled job looks for links to other sites that no longer work (decision 0034).
   * Default: true. With false, it never opens a link, and moderators have no list of broken ones.
   */
  checkExternalLinks?: boolean;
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
  /** The page that explains how to write for this site. The editor and the footer link to it. */
  writingGuide?: WritingGuideConfig;
  /**
   * The page that says what the site stores about people. The footer and the sign-in form link to
   * it, and everyone can read it, also from outside `geoGate.read` (decision 0038).
   */
  privacyPage?: PrivacyPageConfig;
  /**
   * The sentence in the footer that says who writes the site, as plain text. Default: "<name> is
   * written by people who live in <locality.label>." `false` leaves it out.
   */
  footerText?: string | false;
  /**
   * An address that people can write to. The form for a report shows it to anyone who needs an answer
   * (decision 0041).
   */
  contactEmail?: string;
}

export interface WritingGuideConfig {
  /** The slug of an ordinary page, for example "writing-guide". */
  slug: string;
  /**
   * The text of the links. Default: "Writing guide". It isn't the title of the page, because a
   * new title would then change every page of the site.
   */
  label?: string;
}

export const DEFAULT_WRITING_GUIDE_LABEL = 'Writing guide';

export interface PrivacyPageConfig {
  /** The slug of an ordinary page, for example "privacy". */
  slug: string;
  /** The text of the links. Default: "Privacy Policy". Like the one of the guide, it isn't the title. */
  label?: string;
}

export const DEFAULT_PRIVACY_PAGE_LABEL = 'Privacy Policy';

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
  /** The streets and the water under the places. Without it, the map is an empty sheet. */
  basemap?: BasemapConfig;
}

/** A PMTiles archive with the layers of the Protomaps basemap (decision 0013). */
export interface BasemapConfig {
  /**
   * The name of the file, stored in R2 under `map/`, for example `anytown-2026-12.pmtiles`.
   * Browsers keep it for a year, so new tiles need a new name.
   */
  file: string;
  /** Who made the map data. Default: OpenStreetMap, which requires the credit. */
  credit?: { name: string; url: string };
}

/** The credit of map data from OpenStreetMap, which its license requires. */
export const OPENSTREETMAP_CREDIT = {
  name: '© OpenStreetMap contributors',
  url: 'https://www.openstreetmap.org/copyright',
} as const;

/** Where a basemap file lives, both in R2 and in the URL: `map/<file>`. */
export const BASEMAP_PREFIX = 'map/';

/** A page can name another locality and postal code. The region and the country are always these. */
export interface AddressConfig {
  /** The locality as it stands in an address. Default: `locality.name`. */
  locality?: string;
  /** The state, province or county as it stands in an address, for example "XX". */
  region?: string;
  /** Leave it out if the locality has more than one. */
  postalCode?: string;
  /** ISO 3166-1 code of two letters, for example "US". Only search engines see it. */
  country?: string;
}

export interface TaxonomyEntry {
  slug: string;
  /** Singular display name, for example "Restaurant". */
  name: string;
  /** Plural display name, for example "Restaurants". Defaults to `name` + "s". */
  plural?: string;
}

export interface ModerationConfig {
  /** Number of published edits after which a new account becomes trusted automatically. */
  editsUntilTrusted: number;
  /**
   * Who can report a problem to the moderators (decision 0041): everyone who can read the site, only
   * people with an account, or nobody. Default: "everyone".
   */
  reports?: Reporters;
}

export interface LabelsConfig {
  /** What the instance calls one area, for example "Neighborhood" or "Ward". */
  area: string;
  areas: string;
  /**
   * The link to the areas in the site menu, for example "Areas" when `areas` is too long for a
   * menu on one line of a phone. Default: `areas`.
   */
  areasMenu?: string;
  /** The field for the locality in an address, for example "Village". Default: "Locality". */
  addressLocality?: string;
  /** The field for the postal code, for example "ZIP code". Default: "Postal code". */
  postalCode?: string;
}

/** Identity function that gives instance repos type checking and editor completion. */
export function defineConfig(config: GazetteerConfig): GazetteerConfig {
  return config;
}

/** Returns a list of human-readable problems. An empty list means the config is valid. */
export function validateConfig(config: GazetteerConfig): string[] {
  const problems: string[] = [];

  // The name goes into the subject of emails, where a line break could start another header.
  if (!isPlainLine(config.site.name)) {
    problems.push('site.name must be one line of text without invisible characters');
  }
  const { footerText } = config.site;
  if (footerText !== undefined && footerText !== false && !isPlainLine(footerText)) {
    problems.push(
      'site.footerText must be one line of text without invisible characters, or false for no text',
    );
  }
  const { contactEmail } = config.site;
  if (contactEmail !== undefined && normalizeEmail(contactEmail) !== contactEmail.toLowerCase())
    problems.push(`site.contactEmail is not an email address: "${contactEmail}"`);
  if (!isValidOrigin(config.site.origin)) {
    problems.push(`site.origin must be an https origin with no path, got "${config.site.origin}"`);
  }
  if (config.site.contentLicense && !/^https:\/\//.test(config.site.contentLicense.url)) {
    problems.push('site.contentLicense.url must be an https URL');
  }
  checkNamedPage(problems, config, 'writingGuide');
  checkNamedPage(problems, config, 'privacyPage');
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
  const { basemap } = config.map;
  if (basemap && !/^[a-z0-9]+(?:[-.][a-z0-9]+)*\.pmtiles$/.test(basemap.file))
    problems.push(
      'map.basemap.file must be a file name in lowercase letters, digits, dots and hyphens that ends in .pmtiles',
    );
  if (basemap?.credit && !/^https:\/\//.test(basemap.credit.url))
    problems.push('map.basemap.credit.url must start with https://');

  for (const [key, value] of Object.entries(config.address ?? {}))
    if (typeof value === 'string' && !value.trim())
      problems.push(`address.${key} is empty, so leave it out`);
  const country = config.address?.country;
  if (country?.trim() && !/^[A-Z]{2}$/.test(country))
    problems.push(`address.country "${country}" is not an ISO 3166-1 code of two letters`);

  checkAreaPaths(problems, config);

  checkGeoGate(problems, config);
  if (
    !Number.isInteger(config.moderation.editsUntilTrusted) ||
    config.moderation.editsUntilTrusted < 0
  ) {
    problems.push('moderation.editsUntilTrusted must be a whole number of zero or more');
  }
  const { reports } = config.moderation;
  if (reports !== undefined && !REPORTERS.includes(reports))
    problems.push(`moderation.reports must be one of ${REPORTERS.join(', ')}`);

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

/** One line that shows something, without characters that are invisible or turn the text around. */
function isPlainLine(text: string): boolean {
  return text.trim() !== '' && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text);
}

function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** A page of the site that the configuration names. It has to be an ordinary page. */
function checkNamedPage(
  problems: string[],
  config: GazetteerConfig,
  key: 'writingGuide' | 'privacyPage',
): void {
  const page = config.site[key];
  if (!page) return;
  if (!isValidSlug(page.slug)) problems.push(`site.${key}.slug "${page.slug}" is not a valid slug`);
  // Not `routesFor`, which would keep the routes of a configuration that can still change.
  else if (!new Routes(config).isValidPageSlug(page.slug))
    problems.push(`site.${key}.slug "${page.slug}" is already used by the engine or an area path`);
  if (page.label !== undefined && !page.label.trim())
    problems.push(`site.${key}.label is empty, so leave it out`);
}

/**
 * The area path and the former area paths share the root of the URL space with pages and
 * the engine's own routes, so none of them may collide. `areas` is reserved as the storage
 * prefix of area description pages, and it is also the default area path.
 */
function checkAreaPaths(problems: string[], config: GazetteerConfig): void {
  const areaPath = config.areaPath ?? DEFAULT_AREA_PATH;
  const former = config.formerAreaPaths ?? [];
  const owned = (value: string) => value !== DEFAULT_AREA_PATH && RESERVED_SLUGS.has(value);

  if (!isValidSlug(areaPath)) problems.push(`areaPath "${areaPath}" is not a valid slug`);
  else if (owned(areaPath)) problems.push(`areaPath "${areaPath}" is already used by the engine`);

  const seen = new Set<string>();
  for (const path of former) {
    if (!isValidSlug(path)) problems.push(`formerAreaPaths: "${path}" is not a valid slug`);
    else if (path === areaPath || seen.has(path))
      problems.push(`formerAreaPaths: "${path}" appears more than once or equals areaPath`);
    else if (owned(path)) problems.push(`formerAreaPaths: "${path}" is already used by the engine`);
    seen.add(path);
  }
}
