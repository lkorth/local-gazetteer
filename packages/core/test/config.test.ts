import { describe, expect, it } from 'vitest';
import type { GazetteerConfig } from '../src/index.js';
import { isInsideBounds, pluralName, validateConfig } from '../src/index.js';
import { testConfig } from '../src/testing/index.js';

function withChanges(change: (config: GazetteerConfig) => void): GazetteerConfig {
  const copy = structuredClone(testConfig) as GazetteerConfig;
  change(copy);
  return copy;
}

describe('validateConfig', () => {
  it('accepts the test configuration', () => {
    expect(validateConfig(testConfig)).toEqual([]);
  });

  it('accepts a localhost origin for development', () => {
    expect(validateConfig(withChanges((c) => (c.site.origin = 'http://localhost:8787')))).toEqual(
      [],
    );
  });

  it.each([
    [
      'an http origin',
      (c: GazetteerConfig) => (c.site.origin = 'http://anytown.example'),
      'site.origin',
    ],
    [
      'an origin with a path',
      (c: GazetteerConfig) => (c.site.origin = 'https://anytown.example/wiki'),
      'site.origin',
    ],
    [
      'a content license without an https URL',
      (c: GazetteerConfig) => (c.site.contentLicense = { name: 'X', url: 'http://x.example' }),
      'contentLicense',
    ],
    [
      'an unknown time zone',
      (c: GazetteerConfig) => (c.site.timeZone = 'Mars/Olympus'),
      'site.timeZone',
    ],
    ['a latitude out of range', (c: GazetteerConfig) => (c.map.center.lat = 91), 'map.center'],
    [
      'inverted bounds',
      (c: GazetteerConfig) => (c.map.bounds = { sw: c.map.bounds.ne, ne: c.map.bounds.sw }),
      'south-west',
    ],
    [
      'a center outside bounds',
      (c: GazetteerConfig) => (c.map.center = { lat: 45, lng: -100 }),
      'inside map.bounds',
    ],
    ['a zoom out of range', (c: GazetteerConfig) => (c.map.zoom = 30), 'map.zoom'],
    ['a zoom that is not a number', (c: GazetteerConfig) => (c.map.zoom = NaN), 'map.zoom'],
    [
      'an origin with a space in the host',
      (c: GazetteerConfig) => (c.site.origin = 'https://a b'),
      'site.origin',
    ],
    [
      'an origin with a query',
      (c: GazetteerConfig) => (c.site.origin = 'https://anytown.example?x=1'),
      'site.origin',
    ],
    [
      'an origin that is not lowercase',
      (c: GazetteerConfig) => (c.site.origin = 'https://Anytown.example'),
      'site.origin',
    ],
    [
      'a duplicate area',
      (c: GazetteerConfig) => (c.areas = [...c.areas, { slug: 'old-town', name: 'Again' }]),
      'more than once',
    ],
    [
      'an area with an empty name',
      (c: GazetteerConfig) => (c.areas = [{ slug: 'old-town', name: ' ' }]),
      'needs a name',
    ],
    [
      'an area name with a space at the end',
      (c: GazetteerConfig) => (c.areas = [{ slug: 'old-town', name: 'Old Town ' }]),
      'needs a name',
    ],
    [
      'an area that takes an engine route',
      (c: GazetteerConfig) => (c.areas = [{ slug: 'tags', name: 'Tags' }]),
      'reserved by the engine',
    ],
    ['an area path that is not a slug', (c: GazetteerConfig) => (c.areaPath = 'Wards'), 'areaPath'],
    [
      'an area path that takes an engine route',
      (c: GazetteerConfig) => (c.areaPath = 'types'),
      'areaPath',
    ],
    [
      'an area path equal to an area slug',
      (c: GazetteerConfig) => (c.areaPath = 'old-town'),
      'areaPath',
    ],
    [
      'a former area path that is not a slug',
      (c: GazetteerConfig) => (c.formerAreaPaths = ['Bad Path']),
      'formerAreaPaths',
    ],
    [
      'a former area path equal to the area path',
      (c: GazetteerConfig) => {
        c.areaPath = 'wards';
        c.formerAreaPaths = ['wards'];
      },
      'formerAreaPaths',
    ],
    [
      'a repeated former area path',
      (c: GazetteerConfig) => (c.formerAreaPaths = ['wards', 'wards']),
      'formerAreaPaths',
    ],
    [
      'a former area path that takes an engine route',
      (c: GazetteerConfig) => (c.formerAreaPaths = ['recent']),
      'formerAreaPaths',
    ],
    [
      'a bad place type slug',
      (c: GazetteerConfig) => (c.placeTypes = [{ slug: 'Bad Slug', name: 'x' }]),
      'placeTypes',
    ],
    [
      'a bad region code',
      (c: GazetteerConfig) => (c.geoGate.allowedRegions = ['Somewhere']),
      'ISO 3166-2',
    ],
    [
      'a negative trust threshold',
      (c: GazetteerConfig) => (c.moderation.editsUntilTrusted = -1),
      'editsUntilTrusted',
    ],
  ])('reports %s', (_name, change, expected) => {
    const problems = validateConfig(withChanges(change));
    expect(problems.join('\n')).toContain(expected);
  });
});

describe('helpers', () => {
  it('isInsideBounds includes the edges', () => {
    expect(isInsideBounds(testConfig.map.bounds.sw, testConfig.map.bounds)).toBe(true);
    expect(isInsideBounds({ lat: 0, lng: 0 }, testConfig.map.bounds)).toBe(false);
  });

  it('pluralName falls back to adding s', () => {
    expect(pluralName({ slug: 'park', name: 'Park' })).toBe('Parks');
    expect(pluralName({ slug: 'lodging', name: 'Lodging', plural: 'Lodging' })).toBe('Lodging');
  });
});
