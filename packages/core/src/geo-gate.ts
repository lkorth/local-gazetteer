import type { GazetteerConfig } from './config.js';
import type { TrustLevel } from './page.js';
import type { SearchEngine } from './search-engines.js';
import { SEARCH_ENGINES, isSearchEngine } from './search-engines.js';

/**
 * Limits by location (decision 0028). Reading and editing have a limit each, and neither knows of
 * the other. Without a key, there is no such limit.
 */
export interface GeoGateConfig {
  /** Who can read the site without an account. */
  read?: LocationLimit;
  /** Where edits, photos, new accounts and new display names can come from. */
  edit?: EditLimit;
  /**
   * The search engines that may read and index the site, whatever their location. An empty list
   * means none. Without the key, the engine says nothing to search engines, and a limit on reading
   * applies to them like to everyone else.
   */
  searchEngines?: readonly SearchEngine[];
}

/** A visitor is inside if they are in one of the countries or in one of the regions. */
export interface LocationLimit {
  /** ISO 3166-1 codes of two letters, for example "US". */
  countries?: readonly string[];
  /** ISO 3166-2 codes, for example "US-XX". The rest of that country is outside. */
  regions?: readonly string[];
  /**
   * What the site calls all of these together, as it reads after "from" and "in", for example
   * "the United States". Default: "the area around" and the name of the locality.
   */
  label?: string;
}

export interface EditLimit extends LocationLimit {
  /**
   * Whether trusted editors can edit from anywhere. Default: true. Moderators and admins always
   * can, so that they never lock themselves out.
   */
  trustedFromAnywhere?: boolean;
}

/** Where a request comes from, as far as Cloudflare knows. */
export interface VisitorLocation {
  /** ISO 3166-1, or `XX` for unknown and `T1` for Tor. */
  country: string | null;
  /** ISO 3166-2 with the country, for example "US-XX". */
  region: string | null;
}

/** What Cloudflare calls an address that it can't place, and the Tor network. */
const UNKNOWN_COUNTRY = 'XX';
const TOR = 'T1';

/**
 * True if a visitor is inside a limit, or if nothing says that they are outside.
 *
 * - No country: inside. Few addresses have none, nobody can choose such an address, and the person
 *   could do nothing about it.
 * - No region, in a country of which only some regions are inside: inside, for the same reason.
 * - Tor: outside, because anyone can use it from anywhere, so it would open every limit.
 */
export function isInside(limit: LocationLimit, location: VisitorLocation | null): boolean {
  const country = location?.country;
  if (!country || country === UNKNOWN_COUNTRY) return true;
  if (country === TOR) return false;
  if (limit.countries?.includes(country)) return true;
  const regions = limit.regions?.filter((region) => region.startsWith(`${country}-`)) ?? [];
  if (!regions.length) return false;
  return !location.region || regions.includes(location.region);
}

/** True if someone with this role can edit from here. `null` stands for someone signed out. */
export function mayEditFrom(
  limit: EditLimit,
  location: VisitorLocation | null,
  trustLevel: TrustLevel | null,
): boolean {
  if (trustLevel === 'moderator' || trustLevel === 'admin') return true;
  if (trustLevel === 'trusted' && limit.trustedFromAnywhere !== false) return true;
  return isInside(limit, location);
}

/** The words for the places of a limit, for "only from …" and "only in …". */
export function limitLabel(config: GazetteerConfig, limit: LocationLimit): string {
  return limit.label?.trim() ?? `the area around ${config.locality.name}`;
}

/** Reads "US" or "US-XX". For the location that a local development server pretends. */
export function parseLocation(code: string): VisitorLocation | null {
  const match = /^([A-Z][A-Z0-9])(-[A-Z0-9]{1,3})?$/.exec(code);
  return match?.[1] ? { country: match[1], region: match[2] ? code : null } : null;
}

/** Adds the problems of `geoGate` to the list. For `validateConfig`. */
export function checkGeoGate(problems: string[], config: GazetteerConfig): void {
  const gate = config.geoGate;
  if (!gate) return;
  // From before the limits existed. It limited nobody, so it must not start to do so on its own.
  if ('allowedRegions' in gate) {
    const old = (gate as { allowedRegions?: unknown }).allowedRegions;
    const regions = Array.isArray(old) && old.length ? old : ['US-XX'];
    problems.push(
      `geoGate.allowedRegions is gone, and it never limited anyone. For no limits, leave out geoGate. To take edits only from these regions, write geoGate: { edit: { regions: ${JSON.stringify(regions)} } }. A limit on reading goes in geoGate.read.`,
    );
  }
  if (gate.read) checkLimit(problems, 'geoGate.read', gate.read);
  if (gate.edit) checkLimit(problems, 'geoGate.edit', gate.edit);
  for (const engine of gate.searchEngines ?? [])
    if (!isSearchEngine(engine))
      problems.push(
        `geoGate.searchEngines: "${String(engine)}" is not one of ${Object.keys(SEARCH_ENGINES).join(', ')}`,
      );
}

function checkLimit(problems: string[], key: string, limit: LocationLimit): void {
  const { countries = [], regions = [], label } = limit;
  if (!countries.length && !regions.length)
    problems.push(`${key} names no country and no region. For no limit, leave it out.`);
  for (const country of countries)
    if (!COUNTRIES.has(country))
      problems.push(`${key}.countries: "${country}" is not an ISO 3166-1 code of two letters`);
  for (const region of regions) {
    const [, country] = /^([A-Z]{2})-[A-Z0-9]{1,3}$/.exec(region) ?? [];
    if (!country || !COUNTRIES.has(country))
      problems.push(`${key}.regions: "${region}" is not an ISO 3166-2 code, such as "US-XX"`);
    else if (countries.includes(country))
      problems.push(
        `${key}: all of ${country} is in countries, so "${region}" changes nothing. Leave out one of the two.`,
      );
  }
  if (label !== undefined && !label.trim()) problems.push(`${key}.label is empty, so leave it out`);
}

/**
 * Every country code of ISO 3166-1, and `XK` for Kosovo, which Cloudflare uses too. A code that
 * no visitor can have, such as "UK", would shut out the whole country.
 */
const COUNTRIES: ReadonlySet<string> = new Set(
  (
    'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR ' +
    'BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ ' +
    'EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW ' +
    'GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY ' +
    'KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV ' +
    'MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY ' +
    'QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG ' +
    'TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ' +
    'ZM ZW'
  ).split(' '),
);
