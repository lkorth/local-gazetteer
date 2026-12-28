import { describe, expect, it } from 'vitest';
import { isValidPageSlug, isValidSlug, RESERVED_SLUGS, slugify } from '../src/index.js';

describe('slugify', () => {
  it.each([
    ["Lucky's Diner", 'luckys-diner'],
    ['  Main  Street Park ', 'main-street-park'],
    ['Café Crème', 'cafe-creme'],
    ['1st & Elm', '1st-elm'],
    ['---', ''],
    ['-', ''],
    ['--Mill -- Pond--', 'mill-pond'],
    ['日本', ''],
  ])('%s -> %s', (input, expected) => {
    expect(slugify(input)).toBe(expected);
  });

  it('caps length at 100 characters without a trailing hyphen', () => {
    const slug = slugify(`${'a'.repeat(99)} b`);
    expect(slug.length).toBeLessThanOrEqual(100);
    expect(slug.endsWith('-')).toBe(false);
  });

  it('stays fast with a long run of hyphens', () => {
    const run = '-'.repeat(1_000_000);
    expect(slugify(`${run}a${run}b${run}`)).toBe('a-b');
    expect(slugify(run)).toBe('');
  });
});

describe('isValidSlug', () => {
  it('accepts lowercase words joined by single hyphens', () => {
    expect(isValidSlug('old-town')).toBe(true);
    expect(isValidSlug('route-66')).toBe(true);
  });

  it.each(['', 'Old-Town', 'old--town', '-old', 'old-', 'old_town', 'old/town', 'a'.repeat(101)])(
    'rejects %j',
    (value) => {
      expect(isValidSlug(value)).toBe(false);
    },
  );
});

describe('isValidPageSlug', () => {
  it('rejects every reserved slug', () => {
    for (const slug of RESERVED_SLUGS) expect(isValidPageSlug(slug)).toBe(false);
  });

  it('accepts ordinary slugs', () => {
    expect(isValidPageSlug('luckys-diner')).toBe(true);
  });
});
