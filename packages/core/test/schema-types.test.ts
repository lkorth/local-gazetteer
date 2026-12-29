import { describe, expect, it } from 'vitest';
import type { EntryData, PageSummary } from '../src/index.js';
import {
  DEFAULT_VOCABULARY,
  EMPTY_ENTRY_FORM,
  Routes,
  SCHEMA_PLACE_TYPES,
  entryFromForm,
  findEntry,
  formFromEntry,
  isSchemaPlaceType,
  planVocabularyRender,
  schemaTypeLabel,
  validateVocabulary,
  vocabularyFromSeed,
  withEntry,
} from '../src/index.js';
import { testConfig, testVocabulary } from '../src/testing/index.js';

const park = (findEntry(testVocabulary, 'types/park') as { entry: EntryData }).entry;

describe('Schema.org types of place types', () => {
  it('have readable names, each different', () => {
    expect(schemaTypeLabel('BankOrCreditUnion')).toBe('Bank or credit union');
    expect(schemaTypeLabel('Park')).toBe('Park');
    const labels = new Set(SCHEMA_PLACE_TYPES.map(schemaTypeLabel));
    expect(labels.size).toBe(SCHEMA_PLACE_TYPES.length);
  });

  it('are known for every default place type that has one', () => {
    expect(validateVocabulary(DEFAULT_VOCABULARY)).toEqual([]);
    const type = (slug: string) =>
      DEFAULT_VOCABULARY.placeTypes.find((t) => t.slug === slug)?.schemaType;
    expect(type('cafe')).toBe('CafeOrCoffeeShop');
    expect(type('trail')).toBeUndefined();
  });

  it('come from the seed, and an unknown one is refused', () => {
    const seed = (schemaType: string) =>
      vocabularyFromSeed({
        placeTypes: [
          {
            slug: 'mill',
            name: 'Mill',
            group: 'shopping',
            ...(isSchemaPlaceType(schemaType)
              ? { schemaType }
              : { schemaType: schemaType as 'Park' }),
          },
        ],
      }).placeTypes.at(-1);
    expect(seed('Store')?.schemaType).toBe('Store');
    expect(() => seed('Person')).toThrow(
      'place type "mill" has the unknown Schema.org type "Person"',
    );
  });

  it('go through the admin form', () => {
    expect(formFromEntry(park).schemaType).toBe('Park');
    const save = (schemaType: string) =>
      entryFromForm('place-type', { ...formFromEntry(park), schemaType }, testVocabulary, 'park');
    expect(save('Playground')).toMatchObject({ ok: true, entry: { schemaType: 'Playground' } });
    const plain = save('');
    if (!plain.ok) throw new Error(plain.errors.join());
    expect(plain.entry).not.toHaveProperty('schemaType');
    expect(withEntry(testVocabulary, plain.entry).placeTypes[1]).not.toHaveProperty('schemaType');
    expect(save('Person')).toEqual({
      ok: false,
      errors: ['Choose a type for search engines from the list.'],
    });
    const area = { ...EMPTY_ENTRY_FORM, name: 'Hill', schemaType: 'Park' };
    const other = entryFromForm('area', area, testVocabulary, null);
    expect(other.ok && other.entry).not.toHaveProperty('schemaType');
  });

  it('render the places again when the type of their primary place type changes', () => {
    const page = (slug: string, fields: Partial<PageSummary>): PageSummary => ({
      slug,
      title: slug,
      type: 'place',
      tags: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
      ...fields,
    });
    const routes = new Routes(testConfig);
    const targets = planVocabularyRender(routes, {
      before: testVocabulary,
      after: withEntry(testVocabulary, { ...park, schemaType: 'Playground' }),
      pages: [
        page('elm-park', { placeType: 'park' }),
        page('diner', { placeType: 'restaurant', otherPlaceTypes: ['park'] }),
      ],
      photoIds: [],
      entries: new Map(),
    });
    expect(targets.map((t) => routes.targetPath(t))).toEqual(['/elm-park']);
  });
});
