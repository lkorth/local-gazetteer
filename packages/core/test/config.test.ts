import { describe, expect, it } from 'vitest';
import type { GazetteerConfig } from '../src/index.js';
import { isInsideBounds, pluralName, routesFor, validateConfig } from '../src/index.js';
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

  it.each(['', '  ', 'Anytown\r\nBcc: x@anytown.example', 'Any\u200btown'])(
    'refuses the site name %j, which goes into the subject of emails',
    (name) => {
      expect(validateConfig(withChanges((c) => (c.site.name = name)))).toEqual([
        'site.name must be one line of text without invisible characters',
      ]);
    },
  );

  it('keeps no routes of a configuration that can still change', () => {
    const config = withChanges((c) => (c.site.writingGuide = { slug: 'writing-guide' }));
    validateConfig(config);
    config.areaPath = 'wards';
    expect(routesFor(config).areaPath).toBe('wards');
  });

  it.each([{ slug: 'writing-guide' }, { slug: 'house-rules', label: 'House rules' }])(
    'accepts the writing guide %o',
    (guide) => {
      expect(validateConfig(withChanges((c) => (c.site.writingGuide = guide)))).toEqual([]);
    },
  );

  it.each(['Made by volunteers from Anytown & beyond.', false] as const)(
    'accepts the footer text %o',
    (text) => {
      expect(validateConfig(withChanges((c) => (c.site.footerText = text)))).toEqual([]);
    },
  );

  it.each(['', ' ', 'Two\nlines', 'Turned \u202earound', 'Two\u2028lines'])(
    'refuses the footer text %j',
    (text) => {
      expect(validateConfig(withChanges((c) => (c.site.footerText = text)))).toEqual([
        expect.stringContaining('site.footerText must be one line of text'),
      ]);
    },
  );

  it.each([{ slug: 'privacy' }, { slug: 'your-data', label: 'Your data' }])(
    'accepts the privacy page %o',
    (page) => {
      expect(validateConfig(withChanges((c) => (c.site.privacyPage = page)))).toEqual([]);
    },
  );

  // Everyone can read this page, so it must never name a listing or an address of the engine.
  it.each([
    ['', 'is not a valid slug'],
    ['/privacy', 'is not a valid slug'],
    ['Privacy', 'is not a valid slug'],
    ['types/park', 'is not a valid slug'],
    ['privacy/..', 'is not a valid slug'],
    ['recent', 'is already used'],
    ['search', 'is already used'],
    ['media', 'is already used'],
    ['wards', 'is already used'],
    ['districts', 'is already used'],
  ])('refuses the privacy page "%s"', (slug, problem) => {
    const config = withChanges((c) => {
      c.areaPath = 'wards';
      c.formerAreaPaths = ['districts'];
      c.site.privacyPage = { slug };
    });
    expect(validateConfig(config)).toEqual([
      expect.stringContaining(`site.privacyPage.slug "${slug}" ${problem}`),
    ]);
  });

  it.each([
    [
      'a privacy page with a blank label',
      (c: GazetteerConfig) => (c.site.privacyPage = { slug: 'privacy', label: ' ' }),
      'site.privacyPage.label is empty',
    ],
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
      'a writing guide that is not a slug',
      (c: GazetteerConfig) => (c.site.writingGuide = { slug: '/Writing guide' }),
      'site.writingGuide.slug "/Writing guide" is not a valid slug',
    ],
    [
      'a writing guide on an engine route',
      (c: GazetteerConfig) => (c.site.writingGuide = { slug: 'recent' }),
      'site.writingGuide.slug "recent" is already used',
    ],
    [
      'a writing guide on the area path',
      (c: GazetteerConfig) => {
        c.areaPath = 'wards';
        c.site.writingGuide = { slug: 'wards' };
      },
      'site.writingGuide.slug "wards" is already used',
    ],
    [
      'a writing guide on a former area path',
      (c: GazetteerConfig) => {
        c.areaPath = 'wards';
        c.formerAreaPaths = ['districts'];
        c.site.writingGuide = { slug: 'districts' };
      },
      'site.writingGuide.slug "districts" is already used',
    ],
    [
      'a writing guide with a blank label',
      (c: GazetteerConfig) => (c.site.writingGuide = { slug: 'writing-guide', label: ' ' }),
      'site.writingGuide.label is empty',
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
    [
      'a basemap in another folder',
      (c: GazetteerConfig) => (c.map.basemap = { file: '../tiles.pmtiles' }),
      'map.basemap.file',
    ],
    [
      'a basemap credit without https',
      (c: GazetteerConfig) =>
        (c.map.basemap = { file: 'a-1.pmtiles', credit: { name: 'A', url: 'javascript:1' } }),
      'map.basemap.credit.url',
    ],
    [
      'an address part that is blank',
      (c: GazetteerConfig) => (c.address = { region: ' ' }),
      'address.region is empty',
    ],
    [
      'a country that is not a code',
      (c: GazetteerConfig) => (c.address = { country: 'Anyland' }),
      'address.country',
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
    ['an area path that is not a slug', (c: GazetteerConfig) => (c.areaPath = 'Wards'), 'areaPath'],
    [
      'an area path that takes an engine route',
      (c: GazetteerConfig) => (c.areaPath = 'types'),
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
