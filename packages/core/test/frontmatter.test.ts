import { describe, expect, it } from 'vitest';
import {
  MAX_TITLE_LENGTH,
  MAX_SOURCE_BYTES,
  formatPageSource,
  parsePageSource,
  replaceTitle,
  splitFrontmatter,
  suggestedTitle,
  validateFrontmatter,
} from '../src/index.js';
import { testConfig, testVocabulary } from '../src/testing/index.js';

const valid = `---
title: Lucky's Diner
type: place
place_type: restaurant
location: { lat: 40.01, lng: -100.02 }
area: old-town
tags: [cash-only, breakfast, breakfast]
summary: Pancakes since forever.
---

# Hello
`;

describe('parsePageSource', () => {
  const filled = (char: string, bytes: number) => {
    const size = new TextEncoder().encode(char).length;
    return valid + char.repeat((bytes - valid.length) / size);
  };
  const problem = (over: string) => ({
    ok: false,
    errors: [`The page is too long by about ${over}. Shorten it, or split it into two pages.`],
  });
  const parse = (source: string) => parsePageSource(source, testConfig, testVocabulary);

  it('refuses a source over the length limit, and says by how much', () => {
    expect(parse(filled('x', MAX_SOURCE_BYTES))).toMatchObject({ ok: true });
    expect(parse(filled('x', MAX_SOURCE_BYTES + 1))).toEqual(problem('1 character'));
    expect(parse(filled('x', MAX_SOURCE_BYTES + 1234))).toEqual(problem('1,234 characters'));
  });

  it('counts bytes, and names the characters that they make', () => {
    const source = valid + 'é'.repeat(MAX_SOURCE_BYTES / 2);
    expect(source.length).toBeLessThan(MAX_SOURCE_BYTES);
    const result = parse(source);
    expect(result.ok).toBe(false);
    // Each of these letters takes two bytes, and the frontmatter is the part that doesn't fit.
    const [error = ''] = result.ok ? [] : result.errors;
    const over = Number(/about (\d+) characters/.exec(error)?.[1]);
    expect(over).toBeGreaterThan(valid.length / 2);
    expect(over).toBeLessThan(valid.length);
  });

  it('parses and normalizes valid frontmatter', () => {
    const result = parsePageSource(valid, testConfig, testVocabulary);
    expect(result).toEqual({
      ok: true,
      value: {
        frontmatter: {
          title: "Lucky's Diner",
          type: 'place',
          placeType: 'restaurant',
          location: { lat: 40.01, lng: -100.02 },
          area: 'old-town',
          tags: ['breakfast', 'cash-only'],
          summary: 'Pancakes since forever.',
        },
        body: '# Hello\n',
      },
    });
  });

  it('accepts Windows line endings and an empty body', () => {
    const result = parsePageSource(
      '---\r\ntitle: A\r\ntype: topic\r\n---',
      testConfig,
      testVocabulary,
    );
    expect(result).toMatchObject({ ok: true, value: { body: '' } });
  });

  it('reads whether a place has closed or an event series has ended, and writes it back', () => {
    const parse = (yaml: string) =>
      parsePageSource(`---\ntitle: The Bijou\n${yaml}\n---\n\nText`, testConfig, testVocabulary);
    for (const type of ['place', 'event-series']) {
      const former = parse(`type: ${type}\nformer: true`);
      if (!former.ok) throw new Error(former.errors.join());
      expect(former.value.frontmatter.former).toBe(true);
      const written = formatPageSource(former.value.frontmatter, former.value.body);
      expect(parsePageSource(written, testConfig, testVocabulary)).toEqual(former);
    }

    for (const type of ['place', 'topic']) {
      const open = parse(`type: ${type}\nformer: false`);
      expect(open.ok && open.value.frontmatter).not.toHaveProperty('former');
      expect(open.ok).toBe(true);
    }
    for (const value of ['yes', '1', 'null', '[true]', '"true"'])
      expect(parse(`type: place\nformer: ${value}`)).toEqual({
        ok: false,
        errors: ['former must be true or false'],
      });
    for (const type of ['history', 'event', 'description'])
      expect(parse(`type: ${type}\nformer: true`)).toEqual({
        ok: false,
        errors: ['former is only allowed on place and event-series pages'],
      });
  });

  it('requires a frontmatter block', () => {
    expect(parsePageSource('# No frontmatter', testConfig, testVocabulary)).toMatchObject({
      ok: false,
    });
  });

  it('reports YAML syntax errors', () => {
    const result = parsePageSource('---\ntitle: [unclosed\n---\n', testConfig, testVocabulary);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0]).toMatch(/not valid YAML/);
  });

  it('refuses YAML aliases, which can be used for "billion laughs" attacks', () => {
    const result = parsePageSource(
      '---\na: &a [x]\ntitle: *a\ntype: topic\n---\n',
      testConfig,
      testVocabulary,
    );
    expect(result.ok).toBe(false);
  });
});

describe('validateFrontmatter', () => {
  const errorsFor = (data: unknown) => {
    const result = validateFrontmatter(data, testConfig, testVocabulary);
    return result.ok ? [] : result.errors;
  };

  it.each([
    ['a list instead of a map', ['title'], 'key: value'],
    ['null', null, 'key: value'],
    ['a missing title', { type: 'topic' }, 'title is required'],
    ['a long title', { title: 'x'.repeat(201), type: 'topic' }, '200 characters'],
    ['an unknown type', { title: 'A', type: 'shop' }, 'type must be one of'],
    [
      'a misspelled key',
      { title: 'A', type: 'place', placetype: 'park' },
      'unknown frontmatter key "placetype"',
    ],
    [
      'a location with null and empty values',
      { title: 'A', type: 'place', location: { lat: null, lng: '' } },
      'numeric lat and lng',
    ],
    [
      'a location with numbers as text',
      { title: 'A', type: 'place', location: { lat: '40', lng: '-100' } },
      'numeric lat and lng',
    ],
    [
      'a location as a list',
      { title: 'A', type: 'place', location: [40, -100] },
      'numeric lat and lng',
    ],
    [
      'place_type on a topic',
      { title: 'A', type: 'topic', place_type: 'park' },
      'only allowed on place pages',
    ],
    ['an unknown place_type', { title: 'A', type: 'place', place_type: 'zoo' }, 'not in this site'],
    [
      'a non-numeric location',
      { title: 'A', type: 'place', location: { lat: 'x', lng: 1 } },
      'numeric lat',
    ],
    ['a null location', { title: 'A', type: 'place', location: null }, 'numeric lat'],
    [
      'a location outside bounds',
      { title: 'A', type: 'place', location: { lat: 10, lng: 10 } },
      'outside',
    ],
    ['an unknown area', { title: 'A', type: 'topic', area: 'nowhere' }, "this site's areas"],
    [
      'a description page inside an area',
      { title: 'Old Town', type: 'description', area: 'riverside' },
      'cannot belong to an area',
    ],
    [
      'tags that are not slugs',
      { title: 'A', type: 'topic', tags: ['Not A Slug'] },
      'lowercase slugs',
    ],
    ['tags that are not a list', { title: 'A', type: 'topic', tags: 'one' }, 'lowercase slugs'],
    [
      'too many tags',
      { title: 'A', type: 'topic', tags: Array.from({ length: 31 }, (_, i) => `t${i}`) },
      'at most',
    ],
    ['a long summary', { title: 'A', type: 'topic', summary: 'x'.repeat(301) }, '300 characters'],
  ])('reports %s', (_name, data, expected) => {
    expect(errorsFor(data).join('\n')).toContain(expected);
  });
});

describe('validateFrontmatter: blank summary', () => {
  it('leaves out a summary that is only whitespace', () => {
    const result = validateFrontmatter(
      { title: 'A', type: 'topic', summary: '   ' },
      testConfig,
      testVocabulary,
    );
    expect(result).toEqual({ ok: true, value: { title: 'A', type: 'topic', tags: [] } });
  });
});

describe('suggestedTitle', () => {
  it('makes one line of what an address holds, as long as a title can be', () => {
    expect(suggestedTitle('  Elm \n\t Park\u0000 ')).toBe('Elm Park');
    expect(suggestedTitle(undefined)).toBe('');
    expect(suggestedTitle('x'.repeat(5000))).toBe('x'.repeat(MAX_TITLE_LENGTH));
  });

  it('leaves out characters that nobody sees, but not the ones inside an emoji', () => {
    expect(suggestedTitle('\u200b\u2060\ufeff\u3164\u00ad\u2800')).toBe('');
    expect(suggestedTitle('Elm \u200b Park')).toBe('Elm Park');
    expect(suggestedTitle('\u202eElm\u202c \u2067Park\u2069\u200f')).toBe('Elm Park');
    expect(suggestedTitle('El\u200dm\u200d')).toBe('Elm');
    for (const emoji of ['👩‍🌾', '❤️‍🔥', '🧑🏽‍🚒', '☕️', '🏃‍♀️'])
      expect(suggestedTitle(`${emoji} Farm`)).toBe(`${emoji} Farm`);
    // The limit can cut a joined emoji in two.
    const start = 'x'.repeat(MAX_TITLE_LENGTH - 3);
    expect(suggestedTitle(`${start}👩‍🌾`)).toBe(`${start}👩`);
  });

  it('never cuts a character in half', () => {
    const start = 'x'.repeat(MAX_TITLE_LENGTH - 1);
    expect(suggestedTitle(`${start}🌳`)).toBe(start);
    expect(suggestedTitle('🌳 Elm Park')).toBe('🌳 Elm Park');
  });
});

describe('splitFrontmatter', () => {
  it('splits the YAML block from the body without validating it', () => {
    expect(splitFrontmatter('---\nplace_type: gone\n---\n\nBody text\n')).toEqual({
      yaml: 'place_type: gone',
      body: 'Body text\n',
    });
  });

  it('returns null when there is no frontmatter block', () => {
    expect(splitFrontmatter('Just text')).toBeNull();
  });
});

describe('formatPageSource', () => {
  it('round-trips through parsePageSource', () => {
    const parsed = parsePageSource(valid, testConfig, testVocabulary);
    if (!parsed.ok) throw new Error('fixture must parse');
    const source = formatPageSource(parsed.value.frontmatter, parsed.value.body);
    expect(parsePageSource(source, testConfig, testVocabulary)).toEqual({
      ok: true,
      value: { frontmatter: parsed.value.frontmatter, body: '# Hello\n' },
    });
  });

  it('omits empty optional fields', () => {
    expect(formatPageSource({ title: 'A', type: 'topic', tags: [] }, 'Body')).toBe(
      '---\ntitle: A\ntype: topic\n---\n\nBody',
    );
  });
});

describe('replaceTitle', () => {
  it('changes only the title and keeps the rest of the source as written', () => {
    const source =
      '---\n# Kept comment\ntitle: Downtown\ntype: description\ntags: [history]\n---\n\nThe text.\n';
    expect(replaceTitle(source, 'Old Town')).toBe(
      '---\n# Kept comment\ntitle: Old Town\ntype: description\ntags: [ history ]\n---\n\nThe text.\n',
    );
  });

  it('adds a title that is missing', () => {
    expect(replaceTitle('---\ntype: description\n---\n\nText', 'Old Town')).toBe(
      '---\ntype: description\ntitle: Old Town\n---\n\nText',
    );
  });

  it('quotes a title that YAML would otherwise read differently', () => {
    const out = replaceTitle('---\ntitle: x\ntype: topic\n---\n', 'Old Town: North') ?? '';
    const parsed = parsePageSource(out, testConfig, testVocabulary);
    expect(parsed.ok && parsed.value.frontmatter.title).toBe('Old Town: North');
  });

  it.each([
    ['no frontmatter', 'Just text.'],
    ['frontmatter that is not YAML', '---\ntitle: [unclosed\n---\n'],
    ['frontmatter that is a list', '---\n- a\n---\n'],
  ])('returns null for %s', (_name, source) => {
    expect(replaceTitle(source, 'Old Town')).toBeNull();
  });
});

describe('other_place_types', () => {
  const spots = ['a', 'b', 'c', 'd'].map((slug) => ({
    slug,
    name: slug,
    group: 'food-and-drink',
    terms: [],
  }));
  const vocabulary = {
    ...testVocabulary,
    placeTypes: [...testVocabulary.placeTypes, ...spots],
    retired: [{ kind: 'place-type' as const, slug: 'old', name: 'Old', group: 'food-and-drink' }],
  };
  const check = (fields: Record<string, unknown>) =>
    validateFrontmatter(
      { title: 'A', type: 'place', place_type: 'park', ...fields },
      testConfig,
      vocabulary,
    );

  it('are sorted, and leave out repeats and the primary type', () => {
    const result = check({ other_place_types: ['restaurant', 'old', 'park', 'old'] });
    expect(result.ok && result.value.otherPlaceTypes).toEqual(['old', 'restaurant']);
  });

  it('are left out when there are none', () => {
    for (const list of [[], ['park']]) {
      const result = check({ other_place_types: list });
      expect(result.ok && 'otherPlaceTypes' in result.value).toBe(false);
    }
  });

  it.each([
    ['text', { other_place_types: 'restaurant' }, 'must be a list'],
    ['a list with a number', { other_place_types: [5] }, 'must be a list'],
    ['an unknown type', { other_place_types: ['zoo'] }, '"zoo" is not in this site'],
    ['too many', { other_place_types: ['a', 'b', 'c', 'd'] }, 'at most 3 other'],
    [
      'no primary type',
      { place_type: undefined, other_place_types: ['restaurant'] },
      'needs a place_type',
    ],
    [
      'a topic',
      { type: 'topic', place_type: undefined, other_place_types: ['restaurant'] },
      'only allowed on place pages',
    ],
  ])('refuse %s', (_name, fields, message) => {
    const result = check(fields);
    expect(result.ok ? '' : result.errors.join()).toContain(message);
  });

  it('survive a round trip through a page source', () => {
    const result = check({ other_place_types: ['restaurant'] });
    if (!result.ok) throw new Error(result.errors.join());
    const parsed = parsePageSource(formatPageSource(result.value, 'Hi'), testConfig, vocabulary);
    expect(parsed.ok && parsed.value.frontmatter).toEqual(result.value);
  });
});

describe('main_photo', () => {
  const id = 'a1'.repeat(16);
  const read = (value: string) =>
    parsePageSource(
      `---\ntitle: Mill\ntype: topic\nmain_photo: ${value}\n---\n\nText`,
      testConfig,
      testVocabulary,
    );

  it('is the address of a photo, and survives a round trip', () => {
    const result = read(`/media/${id}`);
    expect(result.ok && result.value.frontmatter.mainPhoto).toBe(id);
    if (!result.ok) return;
    const { frontmatter, body } = result.value;
    expect(formatPageSource(frontmatter, body)).toContain(`\nmain_photo: /media/${id}\n`);
  });

  it('is nothing else', () => {
    // The path of an image in a text can have other forms, but the page finds only this one.
    const near = [
      `/media/%61${id.slice(1)}`,
      `/%6dedia/${id}`,
      `/media/${id}-800.webp`,
      `/media/${id}/`,
      `/account/photos/${id}/800.webp`,
      `https://anytown.example/media/${id}`,
    ];
    for (const value of ['', id, '/media/x', '[a]', 'https://other.example/x.jpg', '12', ...near])
      expect(read(value), value).toEqual({
        ok: false,
        errors: ['main_photo must be /media/ and the id of a photo'],
      });
  });
});
