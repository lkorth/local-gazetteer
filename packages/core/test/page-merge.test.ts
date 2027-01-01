import { describe, expect, it } from 'vitest';
import type { MergeChoice } from '../src/index.js';
import {
  EMPTY_PAGE_FORM,
  fieldsWithoutKind,
  formFromSource,
  isConflictId,
  mergeConflicts,
  mergePages,
  mergedFields,
} from '../src/index.js';

/** A page source from lines of frontmatter. */
const page = (lines: string, body = 'Green.') => `---\n${lines.trim()}\n---\n\n${body}`;

const BASE = page(`
title: Elm Park
type: place
place_type: park
address:
  street: 1 Elm Street
location: { lat: 40.1, lng: -75.1 }
tags: [trees, benches]
summary: A park.
`);

const clean = (theirs: string, mine: string, base = BASE) => {
  const merge = mergePages(base, theirs, mine);
  expect(mergeConflicts(merge)).toEqual([]);
  return mergedFields(merge);
};
const fieldsIn = (theirs: string, mine: string, base = BASE) =>
  mergePages(base, theirs, mine).fieldConflicts.map(({ field }) => field);

describe('mergePages', () => {
  it('merges the fields one by one, and the text', () => {
    const theirs = BASE.replace('Elm Park', 'The Elm Park').replace('Green.', 'Green. Theirs.');
    const mine = BASE.replace('A park.', 'A small park.').replace('place_type: park\n', '');
    expect(clean(theirs, mine)).toEqual({
      ...formFromSource(BASE),
      title: 'The Elm Park',
      summary: 'A small park.',
      placeType: '',
      body: 'Green. Theirs.',
    });
  });

  it('returns the other side if one side changed nothing, and the page that both have', () => {
    const other = page('title: Another\ntype: topic\ntags: [b, a]', 'Text.\n');
    for (const [theirs, mine] of [
      [other, BASE],
      [BASE, other],
      [other, other],
    ] as const)
      expect(clean(theirs, mine)).toEqual(formFromSource(other));
  });

  it('takes the tags that either side added, without the ones that either side removed', () => {
    const tags = (list: string) => BASE.replace('[trees, benches]', list);
    expect(clean(tags('[trees, pond]'), tags('[swings, benches, trees]'))?.tags).toBe(
      'pond, swings, trees',
    );
    // Only the order is different.
    expect(clean(tags('[benches, trees]'), tags('[pond, trees]'))?.tags).toBe('pond, trees');
  });

  it('merges the other place types and the event categories in the same way', () => {
    const event = (list: string) => page(`title: Fair\ntype: event\nevent_categories: ${list}`);
    expect(
      clean(event('[fair, music]'), event('[food]'), event('[fair]'))?.eventCategories,
    ).toEqual(['food', 'music']);
    const place = (list: string) =>
      page(`title: Cafe\ntype: place\nplace_type: cafe\nother_place_types: ${list}`);
    expect(clean(place('[bar, shop]'), place('[]'), place('[bar]'))?.otherPlaceTypes).toEqual([
      'shop',
    ]);
  });

  it('asks about a field that both changed in another way, and about nothing else', () => {
    const theirs = BASE.replace('A park.', 'A big park.').replace('Elm Park', 'Same');
    const mine = BASE.replace('A park.', 'A small park.').replace('Elm Park', 'Same');
    const merge = mergePages(BASE, theirs, mine);
    const [conflict] = merge.fieldConflicts;
    expect(mergeConflicts(merge)).toEqual([conflict]);
    expect(conflict).toMatchObject({ field: 'summary' });
    const take = (choice: MergeChoice) => mergedFields(merge, { [conflict!.id]: choice });
    expect(take('theirs')).toMatchObject({ summary: 'A big park.', title: 'Same' });
    expect(take('mine')).toMatchObject({ summary: 'A small park.', title: 'Same' });
    expect(take('both')).toBeNull();
    expect(mergedFields(merge)).toBeNull();
    // An answer doesn't fit another version of the field.
    const later = mergePages(BASE, theirs.replace('big', 'huge'), mine);
    expect(mergedFields(later, { [conflict!.id]: 'mine' })).toBeNull();
  });

  it('takes an address and a location as a whole', () => {
    // Together, they would name a place that nobody meant.
    expect(
      fieldsIn(
        BASE.replace('1 Elm Street', '5 Oak Street'),
        BASE.replace('1 Elm Street', '1 Elm Street\n  postal_code: "12345"'),
      ),
    ).toEqual(['address']);
    expect(fieldsIn(BASE.replace('40.1', '40.2'), BASE.replace('-75.1', '-75.2'))).toEqual([
      'location',
    ]);
  });

  it('asks about the kind of page if it would drop what the other side filled in', () => {
    const topic = page('title: Elm\ntype: topic');
    const place = page('title: Elm\ntype: place');
    const filled = page('title: Elm\ntype: place\naddress: { street: 1 Elm Street }');
    for (const [theirs, mine] of [
      [topic, filled],
      [filled, topic],
    ] as const) {
      const merge = mergePages(place, theirs, mine);
      expect(merge.fieldConflicts.map(({ field }) => field)).toEqual(['type']);
      expect(merge.fields.addressStreet).toBe('1 Elm Street');
    }
    // The address changed on one side and went away with the kind on the other one.
    const moved = filled.replace('1 Elm', '2 Elm');
    expect(fieldsIn(topic, moved, filled)).toEqual(['type']);
    // Nobody touched the address, and another field doesn't matter.
    expect(
      fieldsIn(topic.replace('Elm', 'A'), filled.replace('title: Elm', 'title: B'), filled),
    ).toEqual(['title']);
  });

  it('keeps the fields of a kind if the page keeps the kind after all', () => {
    const cafe = page(
      'title: Elm\ntype: place\nplace_type: cafe\nother_place_types: [bar]\nformer: true\naddress: { street: 1 Elm Street }',
    );
    const topic = page('title: Elm\ntype: topic');
    const moved = cafe.replace('1 Elm', '2 Elm').replace('[bar]', '[bar, shop]');
    for (const [theirs, mine, place] of [
      [topic, moved, 'mine'],
      [moved, topic, 'theirs'],
    ] as const) {
      const merge = mergePages(cafe, theirs, mine);
      expect(merge.fieldConflicts.map(({ field }) => field)).toEqual(['type']);
      const { id } = merge.fieldConflicts[0]!;
      expect(mergedFields(merge, { [id]: place })).toEqual(formFromSource(moved));
      // The editor names what the other kind drops.
      const other = mergedFields(merge, { [id]: place === 'mine' ? 'theirs' : 'mine' })!;
      expect(other.type).toBe('topic');
      expect(fieldsWithoutKind('topic', other)).toEqual([
        'place_type',
        'other_place_types',
        'former',
        'address',
      ]);
    }
    // Nobody else touched these fields, so there is nothing to ask.
    const renamed = cafe.replace('title: Elm', 'title: Oak');
    expect(clean(topic, renamed, cafe)).toEqual({ ...formFromSource(topic), title: 'Oak' });
    expect(clean(renamed, topic, cafe)).toEqual({ ...formFromSource(topic), title: 'Oak' });
    expect(clean(topic, cafe.replace('[bar]', '[]'), cafe)).toEqual(formFromSource(topic));
  });

  it('reads a summary on several lines as one line, as the form sends it', () => {
    const long = BASE.replace('summary: A park.', 'summary: |\n  A park\n  with trees.');
    const mine = BASE.replace('A park.', 'A park with trees.').replace('Green.', 'Green!');
    expect(clean(long.replace('with trees', 'with old trees'), mine, long)).toMatchObject({
      summary: 'A park\nwith old trees.\n',
      body: 'Green!',
    });
  });

  it('asks about each field and the text if both wrote a new page', () => {
    const merge = mergePages(
      '',
      page('title: Bench\ntype: topic\ntags: [a]', 'Theirs.'),
      page('title: The Bench\ntype: topic\ntags: [b]', 'Mine.'),
    );
    expect(merge.fieldConflicts.map(({ field }) => field)).toEqual(['title']);
    expect(merge.fields).toMatchObject({ type: 'topic', tags: 'a, b' });
    expect(mergeConflicts(merge)).toHaveLength(2);
    expect(mergedFields(merge, { [merge.fieldConflicts[0]!.id]: 'mine' })).toBeNull();
  });
});

it('knows the ids of its conflicts', () => {
  const merge = mergePages(
    BASE,
    BASE.replace('A park.', 'A big park.').replace('Green.', 'Blue.'),
    BASE.replace('A park.', 'A small park.').replace('Green.', 'Red.'),
  );
  const ids = mergeConflicts(merge).map(({ id }) => id);
  expect(ids).toHaveLength(2);
  expect(ids.every(isConflictId)).toBe(true);
  for (const id of [
    '',
    'title',
    'title-',
    '-1',
    'toString-00000000',
    '0-1',
    ...ids.map((i) => `${i}-`),
  ])
    expect(isConflictId(id), id).toBe(false);
});

it('names the fields that a kind of page can’t have', () => {
  const form = { ...EMPTY_PAGE_FORM, placeType: 'park', eventCategories: ['fair'], former: ' ' };
  expect(fieldsWithoutKind('topic', form)).toEqual(['place_type', 'event_categories']);
  expect(fieldsWithoutKind('place', form)).toEqual(['event_categories']);
});
