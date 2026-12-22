import { describe, expect, it } from 'vitest';
import { entrySuggestions } from '../src/index.js';
import { testVocabulary } from '../src/testing/index.js';

describe('entrySuggestions', () => {
  it('lists the active entries of every kind with the words that find them', () => {
    const vocabulary = {
      ...testVocabulary,
      retired: [
        { kind: 'tag' as const, slug: 'hounds', name: 'hounds', replacement: 'dogs' },
        { kind: 'tag' as const, slug: 'gone', name: 'gone' },
        {
          kind: 'place-type' as const,
          slug: 'common',
          name: 'Common',
          terms: ['green', 'lawn'],
          replacement: 'park',
        },
      ],
      unapprovedTags: [{ slug: 'cats', name: 'cats', status: 'proposed' as const }],
    };
    const all = entrySuggestions(vocabulary, new Map([['dogs', 3]]));
    const find = (path: string) => all.find((e) => e.path === path);
    expect(find('areas/old-town')).toEqual({ path: 'areas/old-town', name: 'Old Town', terms: [] });
    expect(find('tags/dogs')).toEqual({
      path: 'tags/dogs',
      name: 'dogs',
      terms: ['hounds'],
      pages: 3,
    });
    expect(find('tags/breakfast')?.pages).toBe(0);
    expect(find('types/park')).toMatchObject({
      group: 'Parks and outdoors',
      terms: ['green', 'Common', 'lawn'],
    });
    expect(find('types/food-and-drink')?.name).toBe('Food and drink');
    for (const path of ['tags/cats', 'tags/hounds', 'tags/gone', 'types/common'])
      expect(find(path)).toBeUndefined();
  });
});
