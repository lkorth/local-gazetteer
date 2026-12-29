import { describe, expect, it } from 'vitest';
import type { EntryData, EntryForm, Vocabulary } from '../src/index.js';
import {
  DEFAULT_VOCABULARY,
  EMPTY_ENTRY_FORM,
  EMPTY_VOCABULARY,
  Routes,
  canManageVocabulary,
  chosenDefaults,
  currentArea,
  currentPlaceType,
  currentSlug,
  entryFromForm,
  findEntry,
  formFromEntry,
  linkedEntries,
  missingDefaults,
  parsePageSource,
  retireProblems,
  slugsCountedUnder,
  withEntry,
  withMoved,
  withRetired,
} from '../src/index.js';
import { testConfig, testVocabulary } from '../src/testing/index.js';

const routes = new Routes(testConfig);
const form = (fields: Partial<EntryForm>): EntryForm => ({ ...EMPTY_ENTRY_FORM, ...fields });
const entry = (storageSlug: string, vocabulary: Vocabulary = testVocabulary): EntryData => {
  const found = findEntry(vocabulary, storageSlug);
  if (!found) throw new Error(`no entry ${storageSlug}`);
  return found.entry;
};
const cafe: EntryData = {
  kind: 'place-type',
  slug: 'cafe',
  name: 'Café',
  group: 'food-and-drink',
  terms: ['coffee'],
};
/** Restaurant and Café, with Restaurant retired in favor of Café. */
const replaced = withRetired(withEntry(testVocabulary, cafe), entry('types/restaurant'), 'cafe');

describe('entryFromForm', () => {
  it('builds an entry, with a slug from the name', () => {
    expect(
      entryFromForm(
        'place-type',
        form({ name: '  Tea   Room ', group: 'food-and-drink', terms: 'Tea, chai\r\ntea,, ' }),
        testVocabulary,
        null,
      ),
    ).toEqual({
      ok: true,
      entry: {
        kind: 'place-type',
        slug: 'tea-room',
        name: 'Tea Room',
        group: 'food-and-drink',
        terms: ['tea', 'chai'],
      },
    });
    expect(
      entryFromForm(
        'area',
        form({ name: 'The Bluffs', plural: 'The Bluffs', slug: 'bluffs' }),
        testVocabulary,
        null,
      ),
    ).toEqual({
      ok: true,
      entry: { kind: 'area', slug: 'bluffs', name: 'The Bluffs', plural: 'The Bluffs' },
    });
  });

  it.each<[string, EntryData['kind'], Partial<EntryForm>, string | null, string]>([
    ['no name', 'area', { name: ' ' }, null, 'Enter a name.'],
    ['a long name', 'area', { name: 'x'.repeat(101) }, null, 'The name must be 100'],
    ['a long plural', 'area', { name: 'X', plural: 'x'.repeat(101) }, null, 'The plural name must'],
    [
      'a bad slug',
      'area',
      { name: 'X', slug: 'A B' },
      null,
      'The web address can have only lowercase',
    ],
    [
      'a name with no slug',
      'area',
      { name: '東' },
      null,
      'The web address can have only lowercase',
    ],
    ['a taken slug', 'group', { name: 'X', slug: 'park' }, null, 'already belongs to "Park"'],
    ['a taken name', 'area', { name: 'old town', slug: 'x' }, null, '"Old Town" is already in use'],
    ['a rename to a taken name', 'area', { name: 'Riverside' }, 'old-town', 'already in use'],
    ['no group', 'place-type', { name: 'X' }, null, 'Choose a group.'],
    ['an unknown group', 'place-type', { name: 'X', group: 'x' }, null, 'That group isn’t in use'],
    [
      'many search words',
      'place-type',
      { name: 'X', group: 'food-and-drink', terms: Array.from({ length: 51 }, (_, i) => i).join() },
      null,
      'at most 50 search words',
    ],
    [
      'a long search word',
      'place-type',
      { name: 'X', group: 'food-and-drink', terms: 'x'.repeat(101) },
      null,
      'A search word must be',
    ],
  ])('refuses %s', (_, kind, fields, slug, message) => {
    const result = entryFromForm(kind, form(fields), testVocabulary, slug);
    expect(result.ok ? [] : result.errors).toEqual([expect.stringContaining(message)]);
  });

  it('refuses the slug of a retired entry, and says that it can come back', () => {
    const result = entryFromForm('group', form({ name: 'Restaurant' }), replaced, null);
    expect(result).toEqual({
      ok: false,
      errors: [expect.stringContaining('use that entry again')],
    });
  });

  it('lets an area and a place type share a slug and a name', () => {
    expect(entryFromForm('area', form({ name: 'Park' }), testVocabulary, null).ok).toBe(true);
  });

  it('saves an entry whose name another entry has already, if the name stays', () => {
    const twins = withEntry(testVocabulary, { ...cafe, name: 'Restaurant' });
    const kept = form({ ...formFromEntry(entry('types/cafe', twins)), plural: 'Eateries' });
    expect(entryFromForm('place-type', kept, twins, 'cafe').ok).toBe(true);
  });

  it('gives back the same entry from its own form', () => {
    for (const slug of ['types/restaurant', 'types/food-and-drink', 'areas/old-town']) {
      const before = entry(slug);
      expect(
        entryFromForm(before.kind, formFromEntry(before), testVocabulary, before.slug),
      ).toEqual({ ok: true, entry: before });
    }
  });
});

describe('changes', () => {
  it('add an entry last in its kind and change one in place', () => {
    const added = withEntry(testVocabulary, cafe);
    expect(added.placeTypes.map((t) => t.slug)).toEqual(['restaurant', 'park', 'cafe']);
    const renamed = withEntry(added, { ...entry('types/restaurant'), name: 'Diner' });
    expect(renamed.placeTypes.map((t) => t.name)).toEqual(['Diner', 'Park', 'Café']);
    expect(renamed.areas).toBe(testVocabulary.areas);
  });

  it('move entries that named a retired entry to its own replacement', () => {
    const tea = { ...cafe, slug: 'tea-room', name: 'Tea room' };
    const next = withRetired(withEntry(replaced, tea), cafe, 'tea-room');
    expect(next.retired?.map((e) => [e.slug, e.replacement])).toEqual([
      ['cafe', 'tea-room'],
      ['restaurant', 'tea-room'],
    ]);
    const none = withRetired(replaced, cafe, null);
    expect(none.retired?.map((e) => [e.slug, e.replacement])).toEqual([
      ['cafe', undefined],
      ['restaurant', undefined],
    ]);
  });

  it('put a retired entry back in use at the end', () => {
    const back = withEntry(replaced, entry('types/restaurant', replaced));
    expect(back.placeTypes.map((t) => t.slug)).toEqual(['park', 'cafe', 'restaurant']);
    expect(back.retired).toBeUndefined();
  });

  it('move an entry among its siblings, and a place type inside its group', () => {
    const v = withEntry(testVocabulary, cafe);
    const order = (next: Vocabulary | null) => next?.placeTypes.map((t) => t.slug);
    expect(order(withMoved(v, cafe, 'up'))).toEqual(['cafe', 'park', 'restaurant']);
    expect(order(withMoved(v, entry('types/restaurant'), 'down'))).toEqual([
      'cafe',
      'park',
      'restaurant',
    ]);
    expect(withMoved(v, cafe, 'down')).toBeNull();
    expect(withMoved(v, entry('types/park'), 'up')).toBeNull();
    expect(withMoved(v, { ...cafe, slug: 'nowhere' }, 'up')).toBeNull();
    expect(withMoved(v, entry('areas/riverside'), 'up')?.areas.map((a) => a.slug)).toEqual([
      'riverside',
      'old-town',
    ]);
  });
});

describe('retireProblems', () => {
  it('keeps a group with place types, and needs an active replacement of the same kind', () => {
    const problems = (slug: string, replacement: string | null) =>
      retireProblems(testVocabulary, entry(slug), replacement);
    expect(problems('types/food-and-drink', null)[0]).toContain(
      'move or stop using the place types',
    );
    expect(problems('types/park', null)).toEqual([]);
    expect(problems('types/park', 'restaurant')).toEqual([]);
    for (const replacement of ['park', 'food-and-drink', 'nowhere'])
      expect(problems('types/park', replacement)[0]).toContain('that’s in use');
  });
});

describe('retired entries', () => {
  it('lead to their replacement in one step', () => {
    expect(currentSlug(replaced, 'types', 'restaurant')).toBe('cafe');
    expect(currentSlug(replaced, 'types', 'cafe')).toBe('cafe');
    expect(currentSlug(replaced, 'types', 'nowhere')).toBeUndefined();
    expect(currentPlaceType(replaced, 'restaurant')?.name).toBe('Café');
    expect(currentPlaceType(replaced, undefined)).toBeUndefined();
    expect(currentArea(replaced, undefined)).toBeUndefined();
    expect(slugsCountedUnder(replaced, 'types', 'cafe')).toEqual(['cafe', 'restaurant']);
    expect(slugsCountedUnder(replaced, 'areas', 'cafe')).toEqual(['cafe']);
  });

  it('redirect their listing to the replacement', () => {
    const path = (kind: 'group' | 'place-type' | 'area', slug: string) =>
      routes.replacementPath({ kind, slug }, replaced);
    expect(path('place-type', 'restaurant')).toBe('/types/cafe');
    expect(path('place-type', 'cafe')).toBeNull();
    expect(path('place-type', 'nowhere')).toBeNull();
    expect(path('area', 'old-town')).toBeNull();
    expect(routes.replacementPath({ kind: 'home' }, replaced)).toBeNull();
    const none = withRetired(testVocabulary, entry('types/park'), null);
    expect(routes.replacementPath({ kind: 'place-type', slug: 'park' }, none)).toBeNull();
  });

  it('stay valid in a page source, while an unknown entry does not', () => {
    const areas = withRetired(replaced, entry('areas/old-town'), null);
    const parse = (type: string) =>
      parsePageSource(
        `---\ntitle: A\ntype: place\nplace_type: ${type}\narea: old-town\n---\n`,
        testConfig,
        areas,
      );
    expect(parse('restaurant').ok).toBe(true);
    expect(parse('nowhere').ok).toBe(false);
    // A group is no place type, whatever its status.
    expect(parse('food-and-drink').ok).toBe(false);
  });

  it('have a description page that cannot change', () => {
    const page = { type: 'description' as const, title: 'Restaurant', tags: [] };
    expect(routes.checkPage('types/restaurant', page, replaced)).toEqual([
      '"Restaurant" is no longer in use, so its page can’t change',
    ]);
  });

  it('turn a wiki link into a link to the replacement, or into text', () => {
    const lookup = linkedEntries(routes, replaced);
    expect(lookup('types/restaurant')).toEqual({ path: '/types/cafe', name: 'Café' });
    expect(lookup('no-entry')).toBeUndefined();
    const none = linkedEntries(routes, withRetired(testVocabulary, entry('types/park'), null));
    expect(none('types/park')).toBeUndefined();
  });
});

describe('the engine defaults', () => {
  it('are missing only when no entry has the slug, in use or not', () => {
    expect(missingDefaults(DEFAULT_VOCABULARY)).toEqual({ groups: [], placeTypes: [] });
    expect(missingDefaults(EMPTY_VOCABULARY)).toEqual({
      groups: DEFAULT_VOCABULARY.groups,
      placeTypes: DEFAULT_VOCABULARY.placeTypes,
    });
    const slugs = missingDefaults(replaced).placeTypes.map((t) => t.slug);
    expect(slugs).not.toContain('restaurant');
    expect(slugs).toContain('bar');
  });

  it('go to the replacement of a retired group', () => {
    const none = withRetired(replaced, cafe, null);
    const moved = withRetired(none, entry('types/food-and-drink'), 'parks-and-outdoors');
    const bar = missingDefaults(moved).placeTypes.find((t) => t.slug === 'bar');
    expect(bar?.group).toBe('parks-and-outdoors');
  });

  it('leave out a place type whose group is retired with no replacement', () => {
    const none = withRetired(replaced, cafe, null);
    const gone = withRetired(none, entry('types/food-and-drink'), null);
    const slugs = missingDefaults(gone).placeTypes.map((t) => t.slug);
    expect(slugs).not.toContain('bar');
    expect(slugs).toContain('library');
  });

  it('are added with their group, groups first', () => {
    const chosen = chosenDefaults(testVocabulary, new Set(['library', 'civic-and-community']));
    expect(chosen.ok && chosen.entries.map((e) => [e.kind, e.slug])).toEqual([
      ['group', 'civic-and-community'],
      ['place-type', 'library'],
    ]);
  });

  it('are refused without their group, with a name in use, or with nothing chosen', () => {
    const errors = (slugs: string[], vocabulary = testVocabulary) => {
      const result = chosenDefaults(vocabulary, new Set(slugs));
      return result.ok ? [] : result.errors;
    };
    expect(errors(['library'])).toEqual(['Library: Add its group too.']);
    expect(errors(['nowhere'])).toEqual(['Choose at least one entry.']);
    const pub = withEntry(testVocabulary, { ...cafe, slug: 'pub', name: 'Bar' });
    expect(errors(['bar'], pub)[0]).toContain('Bar: "Bar" is already in use');
  });
});

describe('canManageVocabulary', () => {
  it('is only for admins', () => {
    const levels = ['new', 'trusted', 'moderator', 'admin'] as const;
    expect(levels.filter(canManageVocabulary)).toEqual(['admin']);
  });
});

describe('tags', () => {
  const proposed: Vocabulary = {
    ...testVocabulary,
    unapprovedTags: [
      { slug: 'cats', name: 'cats', status: 'proposed' },
      { slug: 'spam', name: 'spam', status: 'rejected' },
    ],
  };
  const tag = (slug: string, v: Vocabulary = proposed) => findEntry(v, `tags/${slug}`)!.entry;

  it('are approved by a save, and sort by name', () => {
    const after = withEntry(proposed, { ...tag('cats'), name: 'all cats' });
    expect(after.tags.map((t) => t.name)).toEqual(['all cats', 'breakfast', 'dogs']);
    expect(after.unapprovedTags?.map((t) => t.slug)).toEqual(['spam']);
    expect(withMoved(after, tag('cats', after), 'down')).toBeNull();
  });

  it('are rejected without a replacement, or become an alias with one', () => {
    const rejected = withRetired(proposed, tag('cats'), null);
    expect(findEntry(rejected, 'tags/cats')?.unapproved?.status).toBe('rejected');
    expect(rejected.retired).toBeUndefined();
    const alias = withRetired(proposed, tag('cats'), 'dogs');
    expect(findEntry(alias, 'tags/cats')?.retired?.replacement).toBe('dogs');
    expect(alias.unapprovedTags?.map((t) => t.slug)).toEqual(['spam']);
    // An approved tag was in use, so it retires.
    expect(findEntry(withRetired(proposed, tag('dogs'), null), 'tags/dogs')?.retired).toBeDefined();
  });

  it('cannot be added while the slug waits for a decision, or with a name in use', () => {
    const add = (name: string) =>
      entryFromForm('tag', { ...EMPTY_ENTRY_FORM, name }, proposed, null);
    const errors = (name: string) => {
      const result = add(name);
      return result.ok ? '' : result.errors.join();
    };
    expect(errors('Cats')).toContain('is waiting for review');
    expect(errors('Spam')).toContain('was rejected');
    expect(errors('Dogs')).toContain('already belongs to "dogs"');
    const plural = { ...EMPTY_ENTRY_FORM, name: 'Local lore', plural: 'x' };
    expect(entryFromForm('tag', plural, proposed, null)).toEqual(add('Local lore'));
    expect(add('Local lore')).toEqual({
      ok: true,
      entry: { kind: 'tag', slug: 'local-lore', name: 'Local lore' },
    });
  });
});
