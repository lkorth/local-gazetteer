import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VOCABULARY,
  currentPlaceTypes,
  currentTags,
  defineSeed,
  describedEntry,
  descriptionTitles,
  findGroup,
  findPlaceType,
  placeTypesOfGroup,
  pluralName,
  validateVocabulary,
  vocabularyFromSeed,
} from '../src/index.js';
import { testVocabulary } from '../src/testing/index.js';

describe('the default vocabulary', () => {
  it('is valid', () => {
    expect(validateVocabulary(DEFAULT_VOCABULARY)).toEqual([]);
  });

  it('gives civic places groups of their own', () => {
    const slugs = DEFAULT_VOCABULARY.groups.map((g) => g.slug);
    expect(slugs).toEqual(
      expect.arrayContaining([
        'parks-and-outdoors',
        'civic-and-community',
        'religion',
        'history-and-culture',
      ]),
    );
  });

  it('puts every group to use', () => {
    for (const group of DEFAULT_VOCABULARY.groups)
      expect(placeTypesOfGroup(DEFAULT_VOCABULARY, group.slug).length, group.slug).toBeGreaterThan(
        0,
      );
  });
});

describe('vocabularyFromSeed', () => {
  it('is the defaults without a seed', () => {
    expect(vocabularyFromSeed()).toEqual(DEFAULT_VOCABULARY);
  });

  it('changes, removes and adds entries, new ones last', () => {
    const vocabulary = vocabularyFromSeed(
      defineSeed({
        remove: ['golf-course', 'campground'],
        groups: [{ slug: 'shopping', name: 'Store', plural: 'Stores' }],
        placeTypes: [
          { slug: 'cafe', terms: ['coffee', 'latte'] },
          { slug: 'feed-mill', name: 'Feed mill', group: 'agriculture', terms: ['grain'] },
        ],
      }),
    );
    expect(findPlaceType(vocabulary, 'golf-course')).toBeUndefined();
    expect(findGroup(vocabulary, 'shopping')).toEqual({
      slug: 'shopping',
      name: 'Store',
      plural: 'Stores',
      symbol: 'shop',
    });
    expect(findPlaceType(vocabulary, 'cafe')).toMatchObject({
      name: 'Café',
      group: 'food-and-drink',
      terms: ['coffee', 'latte'],
    });
    expect(vocabulary.placeTypes.at(-1)).toEqual({
      slug: 'feed-mill',
      name: 'Feed mill',
      group: 'agriculture',
      terms: ['grain'],
    });
  });

  it('drops the default plural when the seed renames an entry without one', () => {
    const vocabulary = vocabularyFromSeed({
      groups: [{ slug: 'food-and-drink', name: 'Diner' }],
      placeTypes: [
        { slug: 'worship', name: 'Chapel' },
        { slug: 'monument', terms: ['bust'] },
      ],
    });
    expect(pluralName(findGroup(vocabulary, 'food-and-drink')!)).toBe('Diners');
    expect(pluralName(findPlaceType(vocabulary, 'worship')!)).toBe('Chapels');
    expect(pluralName(findPlaceType(vocabulary, 'monument')!)).toBe('Statues and monuments');
  });

  it('refuses a slug that the seed removes and changes, or names twice', () => {
    expect(() =>
      vocabularyFromSeed({
        remove: ['cafe'],
        placeTypes: [
          { slug: 'cafe', name: 'Coffee house' },
          { slug: 'bar', name: 'Pub' },
          { slug: 'bar', terms: ['tavern'] },
        ],
      }),
    ).toThrow(/"cafe" is in remove and also changed[\s\S]*"bar" is in the seed more than once/);
  });

  it('starts empty without the defaults', () => {
    const vocabulary = vocabularyFromSeed({
      defaults: false,
      groups: [{ slug: 'places', name: 'Place' }],
      placeTypes: [{ slug: 'spot', name: 'Spot', group: 'places', plural: 'Spots' }],
    });
    expect(vocabulary).toEqual({
      areas: [],
      groups: [{ slug: 'places', name: 'Place' }],
      placeTypes: [{ slug: 'spot', name: 'Spot', group: 'places', terms: [], plural: 'Spots' }],
      eventCategories: [],
      tags: [],
    });
  });

  it('takes the areas from the seed, in order, since the engine has none', () => {
    const vocabulary = vocabularyFromSeed({
      areas: [
        { slug: 'old-town', name: 'Old Town' },
        { slug: 'riverside', name: 'Riverside' },
      ],
    });
    expect(vocabulary.areas.map((a) => a.slug)).toEqual(['old-town', 'riverside']);
    expect(vocabularyFromSeed().areas).toEqual([]);
  });

  it('refuses an empty area plural and names too long for a title', () => {
    expect(() =>
      vocabularyFromSeed({ areas: [{ slug: 'old-town', name: 'Old Town', plural: '' }] }),
    ).toThrow(/area "old-town" has an empty plural name/);
    expect(() =>
      vocabularyFromSeed({ placeTypes: [{ slug: 'cafe', name: 'C'.repeat(101) }] }),
    ).toThrow(/place type "cafe" has a name over 100 characters/);
  });

  it('lets an area share a slug with a place type, since their paths differ', () => {
    expect(vocabularyFromSeed({ areas: [{ slug: 'park', name: 'Park' }] }).areas).toHaveLength(1);
  });

  it('refuses duplicate and badly named areas', () => {
    expect(() =>
      vocabularyFromSeed({
        areas: [
          { slug: 'old-town', name: 'Old Town' },
          { slug: 'old-town', name: 'Again' },
          { slug: 'Bad', name: ' X' },
        ],
      }),
    ).toThrow(
      /area "old-town" appears more than once[\s\S]*area "Bad" has an invalid slug[\s\S]*area "Bad" needs a name/,
    );
  });

  it('refuses a seed that leaves a place type without its group', () => {
    expect(() => vocabularyFromSeed({ remove: ['religion'] })).toThrow(
      'place type "worship" names group "religion", which does not exist',
    );
  });

  it('refuses unknown removals and new entries without the fields they need', () => {
    expect(() =>
      vocabularyFromSeed({
        remove: ['nope'],
        groups: [{ slug: 'markets' }],
        placeTypes: [{ slug: 'kiosk', name: 'Kiosk' }],
      }),
    ).toThrow(/remove: "nope" is not a default[\s\S]*"markets" is new[\s\S]*"kiosk" is new/);
  });
});

describe('validateVocabulary', () => {
  const group = { slug: 'places', name: 'Place' };
  const placeType = { slug: 'spot', name: 'Spot', group: 'places', terms: ['nook'] };

  it('refuses a slug that names a group and a place type, since they share /types/', () => {
    expect(
      validateVocabulary({
        areas: [],
        eventCategories: [],
        tags: [],
        groups: [group],
        placeTypes: [{ ...placeType, slug: 'places' }],
      }),
    ).toEqual(['"places" names more than one group or place type']);
  });

  it('refuses invalid slugs, untrimmed names and empty plurals', () => {
    expect(
      validateVocabulary({
        areas: [],
        eventCategories: [],
        tags: [],
        groups: [{ slug: 'Bad Slug', name: ' Place' }],
        placeTypes: [{ ...placeType, group: 'Bad Slug', plural: '' }],
      }),
    ).toEqual([
      'group "Bad Slug" has an invalid slug',
      'group "Bad Slug" needs a name',
      'place type "spot" has an empty plural name',
    ]);
  });

  it('wants search words in trimmed lower case', () => {
    expect(
      validateVocabulary({
        areas: [],
        eventCategories: [],
        tags: [],
        groups: [group],
        placeTypes: [{ ...placeType, terms: ['Nook', ' den'] }],
      }),
    ).toEqual([
      'place type "spot" has search word "Nook": use trimmed lower case',
      'place type "spot" has search word " den": use trimmed lower case',
    ]);
  });
});

describe('descriptionTitles', () => {
  it('has the name of every entry that can have a description page', () => {
    const titles = descriptionTitles(testVocabulary);
    expect(titles.get('areas/old-town')).toBe('Old Town');
    for (const slug of ['types/food-and-drink', 'types/park', 'events/festival', 'tags/dogs'])
      expect(titles.has(slug), slug).toBe(true);
    for (const [slug, name] of titles)
      expect(describedEntry(testVocabulary, slug)?.entry.name).toBe(name);
  });
});

describe('describedEntry', () => {
  it('finds the entry a storage slug describes', () => {
    expect(describedEntry(testVocabulary, 'areas/old-town')).toEqual({
      kind: 'area',
      entry: { slug: 'old-town', name: 'Old Town' },
    });
    expect(describedEntry(testVocabulary, 'types/park')?.kind).toBe('place-type');
    expect(describedEntry(testVocabulary, 'types/food-and-drink')?.kind).toBe('group');
    for (const slug of [
      'areas/nowhere',
      'types/nowhere',
      'old-town',
      'tags/x',
      'tags/a/b',
      'areas/a/b',
    ])
      expect(describedEntry(testVocabulary, slug), slug).toBeUndefined();
  });
});

describe('lookups', () => {
  it('finds nothing for an unknown or missing slug', () => {
    expect(findPlaceType(DEFAULT_VOCABULARY, undefined)).toBeUndefined();
    expect(findGroup(DEFAULT_VOCABULARY, 'nope')).toBeUndefined();
  });
});

describe('currentPlaceTypes', () => {
  it('gives each type once, the primary one first, through replacements', () => {
    const vocabulary = {
      ...testVocabulary,
      retired: [
        { kind: 'place-type' as const, slug: 'green', name: 'Green', replacement: 'park' },
        { kind: 'place-type' as const, slug: 'gone', name: 'Gone' },
      ],
    };
    const slugs = (placeType: string | undefined, otherPlaceTypes: string[]) =>
      currentPlaceTypes(vocabulary, { ...(placeType ? { placeType } : {}), otherPlaceTypes }).map(
        (t) => t.slug,
      );
    expect(slugs('restaurant', ['green', 'park'])).toEqual(['restaurant', 'park']);
    expect(slugs('park', ['green'])).toEqual(['park']);
    expect(slugs('gone', ['restaurant'])).toEqual(['restaurant']);
    expect(slugs(undefined, [])).toEqual([]);
  });
});

describe('tags', () => {
  it('come from the seed, sorted by name, each slug once', () => {
    const seed = (slugs: string[]) =>
      vocabularyFromSeed({ defaults: false, tags: slugs.map((slug) => ({ slug, name: slug })) });
    expect(seed(['pie', 'art']).tags.map((t) => t.slug)).toEqual(['art', 'pie']);
    expect(() => seed(['pie', 'pie'])).toThrow('tag "pie" appears more than once');
  });

  it('show once each on a page, by name, only if they are approved', () => {
    const vocabulary = {
      ...testVocabulary,
      retired: [
        { kind: 'tag' as const, slug: 'hounds', name: 'hounds', replacement: 'dogs' },
        { kind: 'tag' as const, slug: 'old', name: 'old' },
      ],
      unapprovedTags: [{ slug: 'cats', name: 'cats', status: 'proposed' as const }],
    };
    const shown = currentTags(vocabulary, ['old', 'hounds', 'dogs', 'cats', 'x', 'breakfast']);
    expect(shown.map((t) => t.slug)).toEqual(['breakfast', 'dogs']);
  });
});
