import { describe, expect, it } from 'vitest';
import type { Entry } from '../src/entries.js';
import {
  distanceToStart,
  findEntries,
  findLinks,
  linkAt,
  linkText,
  otherTags,
  parseEntries,
  tagAt,
  tagEnd,
  tagText,
} from '../src/entries.js';

const entry = (path: string, name: string, extra: Partial<Entry> = {}): Entry => ({
  path,
  name,
  terms: [],
  ...extra,
});
const cafe = entry('types/cafe', 'Café', { terms: ['coffee', 'coffee shop', 'espresso'] });
const restaurant = entry('types/restaurant', 'Restaurant', { terms: ['diner', 'eatery'] });
const shop = entry('types/shop', 'Shop', { terms: ['store'] });
const bakery = entry('types/bakery', 'Bakery', { plural: 'Bakeries', terms: ['bread'] });
const oldTown = entry('areas/old-town', 'Old Town');
const history = entry('tags/history', 'history', { pages: 9 });
const historic = entry('tags/historic-buildings', 'historic buildings', { pages: 12 });
const all = [cafe, restaurant, shop, bakery, oldTown, history, historic];
const names = (found: Entry[]) => found.map((e) => e.name);
const find = (query: string, limit = 8) => names(findEntries(all, query, limit));

describe('findEntries', () => {
  it('finds names, plural names and search words, without accents or case', () => {
    expect(find('CAFE')).toEqual(['Café']);
    expect(find('bakeries')).toEqual(['Bakery']);
    expect(find('coff')).toEqual(['Café']);
    expect(find('old-t')).toEqual(['Old Town']);
    expect(find('town')).toEqual(['Old Town']);
  });

  it('puts a name before a search word, and an exact match first', () => {
    expect(find('shop')).toEqual(['Shop', 'Café']);
    expect(find('history')[0]).toBe('history');
    // Neither is exact, so the tag on more pages is first.
    expect(find('hist')).toEqual(['historic buildings', 'history']);
    expect(find('hist', 1)).toEqual(['historic buildings']);
  });

  it('accepts a wrong letter or two in longer words only', () => {
    expect(find('expresso')).toEqual(['Café']);
    expect(find('resturant')).toEqual(['Restaurant']);
    expect(find('shx')).toEqual([]);
    expect(find('xhop')).toEqual(['Shop']);
    expect(find('xyz')).toEqual([]);
    expect(find('zebra crossing')).toEqual([]);
  });

  it('does no slow comparison for a long paste', () => {
    const start = performance.now();
    expect(find('a'.repeat(200_000))).toEqual([]);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('finds nothing for a query with no letters', () => {
    expect(find('  -- ')).toEqual([]);
  });

  it('measures the distance to the start of a text', () => {
    expect(distanceToStart('resta', 'restaurant')).toBe(0);
    expect(distanceToStart('rsta', 'restaurant')).toBe(1);
    expect(distanceToStart('ab', '')).toBe(2);
  });
});

describe('parseEntries', () => {
  it('keeps only entries of the expected shape', () => {
    const bad = [null, 3, { path: 'x' }, { path: 'x', name: 'x', terms: [1] }];
    expect(parseEntries({ entries: [cafe, ...bad] })).toEqual([cafe]);
    expect(parseEntries({ entries: 'x' })).toEqual([]);
    expect(parseEntries(null)).toEqual([]);
  });
});

/** The text before and after the caret, which `^` marks. */
const at = (marked: string) => {
  const caret = marked.indexOf('^');
  return { value: marked.replace('^', ''), caret };
};

describe('tags in the field', () => {
  const choose = (marked: string, slug: string) => {
    const { value, caret } = at(marked);
    const part = tagAt(value, caret);
    if (!part) return null;
    return (
      value.slice(0, part.start) + tagText(value, part, slug) + value.slice(tagEnd(value, part))
    );
  };

  it('replaces the tag at the caret', () => {
    expect(choose('his^', 'history')).toBe('history, ');
    expect(choose('parks, his^', 'history')).toBe('parks, history, ');
    expect(choose('parks, his^ , ', 'history')).toBe('parks, history, ');
    expect(choose('hi^s, parks', 'history')).toBe('history, parks');
    expect(choose('parks, ^', 'history')).toBeNull();
  });

  it('stays fast with a long word before a separator', () => {
    const word = 'a'.repeat(100_000);
    expect(tagAt(`${word},`, word.length + 1)).toBeNull();
    expect(tagAt(`${word} b`, word.length + 2)).toMatchObject({ query: 'b' });
  });

  it('knows the other tags', () => {
    const { value, caret } = at('Parks his^, river');
    expect(otherTags(value, tagAt(value, caret)!)).toEqual(['parks', 'river']);
  });
});

describe('wiki links', () => {
  const choose = (marked: string, chosen: Entry) => {
    const { value, caret } = at(marked);
    const part = linkAt(value, caret);
    if (!part) return null;
    return value.slice(0, part.start) + linkText(value, part, chosen) + value.slice(part.end);
  };

  it('completes the link at the caret', () => {
    expect(choose('In [[old^', oldTown)).toBe('In [[areas/old-town]]');
    expect(choose('In [[old^ and more', oldTown)).toBe('In [[areas/old-town]] and more');
    expect(choose('In [[ol^d]] and', oldTown)).toBe('In [[areas/old-town]] and');
    expect(choose('In [[old^|the center]]', oldTown)).toBe('In [[areas/old-town|the center]]');
    // A pipe that belongs to a table is not part of the link.
    expect(choose('| [[old^ | notes |', oldTown)).toBe('| [[areas/old-town]] | notes |');
    expect(choose('| [[old^ | [[Next]] |', oldTown)).toBe('| [[areas/old-town]] | [[Next]] |');
    expect(choose('[[^\n[[Next]]', oldTown)).toBe('[[areas/old-town]]\n[[Next]]');
    expect(choose('[[old^ then [[Next]]', oldTown)).toBe('[[areas/old-town]] then [[Next]]');
  });

  it('stays out of the way elsewhere', () => {
    for (const marked of ['old^', '[old^', '[[Old]] t^', '[[Old|wor^', '[[Old\ntown^', '^'])
      expect(choose(marked, oldTown), marked).toBeNull();
  });

  it('keeps to one kind after its prefix', () => {
    expect(names(findLinks(all, 'types/', 3))).toEqual(['Café', 'Restaurant', 'Shop']);
    expect(names(findLinks(all, 'types/coffee', 8))).toEqual(['Café']);
    expect(names(findLinks(all, 'tags/old', 8))).toEqual([]);
    expect(names(findLinks(all, 'old', 8))).toEqual(['Old Town']);
    expect(names(findLinks(all, 'and/or', 8))).toEqual([]);
    expect(names(findLinks(all, '', 8))).toEqual([]);
  });
});
