import { describe, expect, it } from 'vitest';
import type { EditLimit, GeoGateConfig, LocationLimit, TrustLevel } from '../src/index.js';
import { isInside, limitLabel, mayEditFrom, parseLocation, validateConfig } from '../src/index.js';
import { testConfig } from '../src/testing/index.js';

/** "US-XX" is a region, "US" a country whose region nobody knows, and "" no country at all. */
const at = (code: string) => parseLocation(code) ?? { country: null, region: null };

describe('isInside', () => {
  const country: LocationLimit = { countries: ['US'] };
  const region: LocationLimit = { regions: ['US-XX', 'US-YY'] };
  const both: LocationLimit = { countries: ['CA'], regions: ['US-XX'] };

  it.each<[string, LocationLimit, string, boolean]>([
    ['the country', country, 'US', true],
    ['any region of the country', country, 'US-ZZ', true],
    ['another country', country, 'CA', false],
    ['a region of another country', country, 'CA-ON', false],
    ['the region', region, 'US-XX', true],
    ['the second region', region, 'US-YY', true],
    ['another region of the same country', region, 'US-ZZ', false],
    ['the same region code in another country', region, 'CA-XX', false],
    ['the country of the region, with no region', region, 'US', true],
    ['a whole country next to a region', both, 'CA-ON', true],
    ['the region next to a whole country', both, 'US-XX', true],
    ['outside of both', both, 'US-YY', false],
    ['no country', country, '', true],
    ['the code for an unknown country', region, 'XX', true],
    ['Tor, with a country', country, 'T1', false],
    ['Tor, with a region', region, 'T1', false],
  ])('%s', (_name, limit, code, expected) => {
    expect(isInside(limit, at(code))).toBe(expected);
  });

  it('lets everyone in if nothing says where they are', () => {
    expect(isInside(region, null)).toBe(true);
  });
});

describe('mayEditFrom', () => {
  const limit: EditLimit = { regions: ['US-XX'] };
  const strict: EditLimit = { ...limit, trustedFromAnywhere: false };

  it.each<[TrustLevel | null, EditLimit, boolean]>([
    [null, limit, false],
    ['new', limit, false],
    ['trusted', limit, true],
    ['trusted', { ...limit, trustedFromAnywhere: true }, true],
    ['trusted', strict, false],
    ['moderator', strict, true],
    ['admin', strict, true],
  ])('%s from outside, with %o: %s', (trustLevel, edit, expected) => {
    expect(mayEditFrom(edit, at('US-ZZ'), trustLevel)).toBe(expected);
    expect(mayEditFrom(edit, at('US-XX'), trustLevel)).toBe(true);
  });
});

describe('parseLocation', () => {
  it.each(['', 'us', 'USA', 'US-', 'US-ABCD', 'US-XX;x', '-XX'])('refuses "%s"', (code) => {
    expect(parseLocation(code)).toBeNull();
  });
});

describe('limitLabel', () => {
  it('names the area around the locality, or what the configuration says', () => {
    expect(limitLabel(testConfig, {})).toBe('the area around Anytown');
    expect(limitLabel(testConfig, { label: ' the United States ' })).toBe('the United States');
  });
});

describe('the configuration', () => {
  const problems = (geoGate: unknown) =>
    validateConfig({ ...testConfig, geoGate: geoGate as GeoGateConfig });

  it.each<GeoGateConfig>([
    {},
    { read: { countries: ['US', 'CA'] } },
    { edit: { regions: ['US-XX', 'GB-ENG', 'FR-75'], label: 'here', trustedFromAnywhere: false } },
    { read: { countries: ['CA'], regions: ['US-XX'] }, searchEngines: [] },
    { searchEngines: ['google', 'bing', 'duckduckgo', 'apple'] },
  ])('accepts %o', (geoGate) => {
    expect(problems(geoGate)).toEqual([]);
  });

  it.each<[string, unknown, string]>([
    ['a limit without places', { read: {} }, 'geoGate.read names no country and no region'],
    ['empty lists', { edit: { countries: [], regions: [] } }, 'geoGate.edit names no country'],
    ['a country in lower case', { read: { countries: ['us'] } }, 'geoGate.read.countries: "us"'],
    ['a code that is no country', { read: { countries: ['UK'] } }, '"UK" is not an ISO 3166-1'],
    [
      'a name as a region',
      { edit: { regions: ['Somewhere'] } },
      '"Somewhere" is not an ISO 3166-2',
    ],
    ['a region of no country', { edit: { regions: ['UK-ENG'] } }, '"UK-ENG" is not an ISO 3166-2'],
    [
      'a region of a country that is inside as a whole',
      { read: { countries: ['US'], regions: ['US-XX'] } },
      'all of US is in countries, so "US-XX" changes nothing',
    ],
    ['an empty label', { read: { countries: ['US'], label: ' ' } }, 'geoGate.read.label is empty'],
    [
      'an unknown search engine',
      { searchEngines: ['altavista'] },
      '"altavista" is not one of google, bing, duckduckgo, apple',
    ],
    ['a name of an object as an engine', { searchEngines: ['toString'] }, '"toString" is not one'],
  ])('reports %s', (_name, geoGate, expected) => {
    expect(problems(geoGate).join('\n')).toContain(expected);
  });

  it.each([
    [['US-XX', 'US-YY'], '{ edit: { regions: ["US-XX","US-YY"] } }'],
    [[], '{ edit: { regions: ["US-XX"] } }'],
  ])('refuses the old key %o and says what to write now', (allowedRegions, expected) => {
    const found = problems({ allowedRegions });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('geoGate.allowedRegions is gone');
    expect(found[0]).toContain(expected);
  });
});
