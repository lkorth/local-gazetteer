import { describe, expect, it } from 'vitest';
import type { EntryData, PageSummary, Vocabulary } from '../src/index.js';
import {
  DEFAULT_VOCABULARY,
  EMPTY_ENTRY_FORM,
  PLACE_SYMBOLS,
  Routes,
  entryFromForm,
  findEntry,
  formFromEntry,
  isPlaceSymbol,
  planVocabularyRender,
  validateVocabulary,
  vocabularyFromSeed,
  withEntry,
  withRetired,
} from '../src/index.js';
import { testConfig, testVocabulary } from '../src/testing/index.js';

const entry = (slug: string) => (findEntry(testVocabulary, slug) as { entry: EntryData }).entry;

describe('symbols of groups and place types', () => {
  it('have names that differ, and keys that are not inherited', () => {
    const names = Object.values(PLACE_SYMBOLS);
    expect(new Set(names).size).toBe(names.length);
    expect(isPlaceSymbol('cafe')).toBe(true);
    expect(isPlaceSymbol('toString')).toBe(false);
    expect(isPlaceSymbol(undefined)).toBe(false);
  });

  it('come with the defaults, for every group', () => {
    expect(validateVocabulary(DEFAULT_VOCABULARY)).toEqual([]);
    expect(DEFAULT_VOCABULARY.groups.filter((g) => !g.symbol)).toEqual([]);
    const cafe = DEFAULT_VOCABULARY.placeTypes.find((t) => t.slug === 'cafe');
    expect(cafe?.symbol).toBe('cafe');
    expect(DEFAULT_VOCABULARY.placeTypes.find((t) => t.slug === 'office')).not.toHaveProperty(
      'symbol',
    );
  });

  it('come from the seed, and an unknown one is refused', () => {
    const seed = (symbol: string) =>
      vocabularyFromSeed({
        defaults: false,
        groups: [{ slug: 'sights', name: 'Sights', symbol: symbol as 'bridge' }],
        placeTypes: [
          { slug: 'ford', name: 'Ford', group: 'sights', symbol: symbol as 'bridge' },
          { slug: 'cave', name: 'Cave', group: 'sights' },
        ],
      });
    const { groups, placeTypes } = seed('water');
    expect([...groups, ...placeTypes].map((e) => e.symbol)).toEqual(['water', 'water', undefined]);
    expect(() => seed('dragon')).toThrow('"ford" has the unknown symbol "dragon"');
  });

  it('go through the admin form of a group and of a place type', () => {
    for (const [slug, list] of [
      ['types/parks-and-outdoors', 'groups'],
      ['types/park', 'placeTypes'],
    ] as const) {
      const before = entry(slug);
      const save = (symbol: string) =>
        entryFromForm(
          before.kind,
          { ...formFromEntry(before), symbol },
          testVocabulary,
          before.slug,
        );
      const saved = save('water');
      if (!saved.ok) throw new Error(saved.errors.join());
      const after = withEntry(testVocabulary, saved.entry);
      expect(after[list][1]).toMatchObject({ slug: before.slug, symbol: 'water' });
      const found = findEntry(after, slug)?.entry;
      expect(found && formFromEntry(found).symbol).toBe('water');
      const plain = save('');
      expect(plain.ok && plain.entry).not.toHaveProperty('symbol');
      expect(save('dragon')).toEqual({ ok: false, errors: ['Choose a symbol from the list.'] });
    }
    const area = { ...EMPTY_ENTRY_FORM, name: 'Hill', symbol: 'park' };
    const other = entryFromForm('area', area, testVocabulary, null);
    expect(other.ok && other.entry).not.toHaveProperty('symbol');
  });
});

describe('a change of a symbol', () => {
  const page = (slug: string, fields: Partial<PageSummary>): PageSummary => ({
    slug,
    title: slug,
    type: 'place',
    tags: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...fields,
  });
  const pages = [
    page('elm-park', { placeType: 'park', area: 'riverside', tags: ['dogs'] }),
    page('inn', { placeType: 'park', otherPlaceTypes: ['restaurant'] }),
    page('diner', { placeType: 'restaurant', otherPlaceTypes: ['park'], area: 'old-town' }),
  ];
  const routes = new Routes(testConfig);
  const plan = (after: Vocabulary) =>
    planVocabularyRender(routes, {
      before: testVocabulary,
      after,
      pages,
      photoIds: [],
      entries: new Map(),
    })
      .map((t) => routes.targetPath(t))
      .sort();

  it('of a place type renders its places, and each listing that shows one of them', () => {
    expect(plan(withEntry(testVocabulary, { ...entry('types/park'), symbol: 'water' }))).toEqual([
      '/',
      '/areas/riverside',
      '/elm-park',
      '/inn',
      '/tags/dogs',
      '/types',
      '/types/food-and-drink',
      '/types/park',
      '/types/parks-and-outdoors',
      '/types/restaurant',
    ]);
  });

  it('of a group renders the lists that show the group', () => {
    const group = { ...entry('types/food-and-drink'), symbol: 'restaurant' as const };
    expect(plan(withEntry(testVocabulary, group))).toEqual([
      '/',
      '/types',
      '/types/food-and-drink',
    ]);
  });

  it('comes with a retirement, when the replacement has another symbol', () => {
    const before = withEntry(testVocabulary, { ...entry('types/park'), symbol: 'park' });
    const after = withRetired(before, { ...entry('types/restaurant') }, 'park');
    const paths = planVocabularyRender(routes, {
      before,
      after,
      pages,
      photoIds: [],
      entries: new Map(),
    }).map((t) => routes.targetPath(t));
    expect(paths).toContain('/diner');
    expect(paths).toContain('/areas/old-town');
  });

  it('comes with a retirement without a replacement, even for a plain dot', () => {
    const paths = plan(withRetired(testVocabulary, entry('types/restaurant'), null));
    expect(paths).toContain('/areas/old-town');
  });
});
