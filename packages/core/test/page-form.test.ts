import { describe, expect, it } from 'vitest';
import {
  EMPTY_PAGE_FORM,
  MAX_SOURCE_BYTES,
  formFromSource,
  mainPhotoOf,
  normalizeNewlines,
  parsePageSource,
  sourceFromForm,
} from '../src/index.js';
import type { PageFormFields } from '../src/index.js';
import { testConfig, testVocabulary } from '../src/testing/index.js';

// Hand-written frontmatter in a style the engine would not write: comments, flow lists.
const stored = `---
# The diner on the square
title: "Lucky's Diner"
type: place
place_type: restaurant
location: { lat: 40.01, lng: -100.02 }
address: { street: 112 Hill Street, postal_code: '01234' }
area: old-town
tags: [cash-only, breakfast]
summary: Pancakes since forever.
---

# Hello

Text.
`;

const fields: PageFormFields = {
  title: "Lucky's Diner",
  type: 'place',
  placeType: 'restaurant',
  otherPlaceTypes: [],
  eventCategories: [],
  former: '',
  area: 'old-town',
  addressStreet: '112 Hill Street',
  addressLocality: '',
  addressPostalCode: '01234',
  lat: '40.01',
  lng: '-100.02',
  tags: 'cash-only, breakfast',
  mainPhoto: '',
  pastedMainPhoto: '',
  summary: 'Pancakes since forever.',
  body: '# Hello\n\nText.\n',
};

describe('formFromSource', () => {
  it('fills every field from a source', () => {
    expect(formFromSource(stored)).toEqual(fields);
  });

  it('fills what it can from frontmatter that does not validate', () => {
    const form = formFromSource('---\ntitle: X\ntype: nonsense\ntags: loose\n---\n\nBody');
    expect(form).toEqual({
      ...EMPTY_PAGE_FORM,
      title: 'X',
      type: 'nonsense',
      tags: 'loose',
      body: 'Body',
    });
  });

  it('puts a source without frontmatter, or with broken YAML, in the body', () => {
    expect(formFromSource('Just text')).toEqual({ ...EMPTY_PAGE_FORM, body: 'Just text' });
    expect(formFromSource('---\n: [\n---\n\nBody').body).toBe('Body');
    expect(formFromSource('---\n- a\n---\n\nBody')).toEqual({ ...EMPTY_PAGE_FORM, body: 'Body' });
  });

  it('turns numbers and booleans into text and ignores other values', () => {
    const form = formFromSource('---\ntitle: 1951\nsummary: true\ntype: [x]\n---\n');
    expect([form.title, form.summary, form.type]).toEqual(['1951', 'true', '']);
  });
});

describe('sourceFromForm', () => {
  it('keeps the stored YAML when only the text changed', () => {
    const result = sourceFromForm(
      { ...fields, body: '# Hello\r\n\r\nNew text.\r\n' },
      stored,
      testConfig,
      testVocabulary,
    );
    expect(result).toEqual({
      ok: true,
      source: stored.replace('Text.', 'New text.'),
    });
  });

  it('gives back the stored source unchanged when nothing changed', () => {
    expect(sourceFromForm(fields, stored, testConfig, testVocabulary)).toEqual({
      ok: true,
      source: stored,
    });
  });

  it('writes standard frontmatter when a field changed', () => {
    const result = sourceFromForm(
      { ...fields, summary: 'Waffles too.' },
      stored,
      testConfig,
      testVocabulary,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.source).toBe(`---
title: Lucky's Diner
type: place
place_type: restaurant
location:
  lat: 40.01
  lng: -100.02
address:
  street: 112 Hill Street
  postal_code: "01234"
area: old-town
tags:
  - breakfast
  - cash-only
summary: Waffles too.
---

# Hello

Text.
`);
    expect(parsePageSource(result.source, testConfig, testVocabulary).ok).toBe(true);
  });

  it('writes standard frontmatter for a new page, leaving out empty fields', () => {
    const result = sourceFromForm(
      {
        ...EMPTY_PAGE_FORM,
        title: ' Elm Park ',
        type: 'place',
        tags: 'Trees  shade,,',
        body: '\n\nHi',
      },
      null,
      testConfig,
      testVocabulary,
    );
    expect(result).toEqual({
      ok: true,
      source: '---\ntitle: Elm Park\ntype: place\ntags:\n  - shade\n  - trees\n---\n\nHi',
    });
  });

  it('writes standard frontmatter when the stored source does not validate', () => {
    const broken = '---\ntitle: Old\ntype: nonsense\n---\n\nText';
    const result = sourceFromForm(
      { ...EMPTY_PAGE_FORM, title: 'Old', type: 'topic', body: 'Text' },
      broken,
      testConfig,
      testVocabulary,
    );
    expect(result).toEqual({ ok: true, source: '---\ntitle: Old\ntype: topic\n---\n\nText' });
    expect(
      sourceFromForm(
        { ...EMPTY_PAGE_FORM, title: 'Old', type: 'topic' },
        'no frontmatter',
        testConfig,
        testVocabulary,
      ).ok,
    ).toBe(true);
  });

  it('keeps the stored YAML when the other place types are the same set', () => {
    const more = stored.replace('area:', 'other_place_types: [park]\narea:');
    expect(formFromSource(more).otherPlaceTypes).toEqual(['park']);
    const same = { ...fields, otherPlaceTypes: ['', ' park ', 'restaurant', 'park'] };
    expect(sourceFromForm(same, more, testConfig, testVocabulary)).toEqual({
      ok: true,
      source: more,
    });
    const none = sourceFromForm(fields, more, testConfig, testVocabulary);
    expect(none.ok && none.source).not.toContain('other_place_types');
    const added = sourceFromForm(same, stored, testConfig, testVocabulary);
    expect(added.ok && added.source).toContain('other_place_types:\n  - park\n');
  });

  it('refuses a location that is not two numbers', () => {
    for (const [lat, lng] of [
      ['40', ''],
      ['', '-100'],
      ['north', '-100'],
    ]) {
      const result = sourceFromForm(
        { ...fields, lat: lat!, lng: lng! },
        stored,
        testConfig,
        testVocabulary,
      );
      expect(result).toEqual({
        ok: false,
        errors: ['location needs both a latitude and a longitude, as numbers'],
      });
    }
  });

  it('writes a changed address, and leaves it out when every part is empty', () => {
    const save = (changed: Partial<PageFormFields>) =>
      sourceFromForm({ ...fields, ...changed }, stored, testConfig, testVocabulary);
    const moved = save({ addressLocality: ' Otherville ', addressPostalCode: ' ' });
    expect(moved.ok && moved.source).toContain(
      'address:\n  street: 112 Hill Street\n  locality: Otherville\narea:',
    );
    const none = save({ addressStreet: '', addressPostalCode: '' });
    expect(none.ok && none.source).not.toContain('address');
  });

  it('refuses an address without a street', () => {
    const save = (changed: Partial<PageFormFields>) =>
      sourceFromForm({ ...fields, ...changed }, stored, testConfig, testVocabulary);
    expect(save({ addressStreet: '' })).toEqual({ ok: false, errors: ['address needs a street'] });
  });

  it('carries a place that has closed there and back, and keeps the YAML of the same page', () => {
    const save = (changed: Partial<PageFormFields>, previous = stored) => {
      const result = sourceFromForm(
        { ...fields, ...changed },
        previous,
        testConfig,
        testVocabulary,
      );
      if (!result.ok) throw new Error(result.errors.join());
      return result.source;
    };
    const closed = save({ former: 'true' });
    expect(closed).toContain('place_type: restaurant\nformer: true\nlocation:');
    expect(formFromSource(closed)).toMatchObject({ former: 'true', title: fields.title });
    expect(save({ former: 'true' }, closed)).toBe(closed);
    expect(save({}, closed)).not.toContain('former');
    // A browser sends nothing else, but a script could.
    expect(save({ former: 'false' }, closed)).not.toContain('former');
    // `false` means the same as no key, so the text of the author stays.
    const open = stored.replace('area:', 'former: false\narea:');
    expect(formFromSource(open).former).toBe('');
    expect(save({}, open)).toBe(open);
    expect(formFromSource(stored.replace('area:', 'former: maybe\narea:')).former).toBe('');
  });

  it('ignores the fields that the chosen kind of page cannot have, also wrong ones', () => {
    const all = {
      ...fields,
      otherPlaceTypes: ['park'],
      eventCategories: ['festival'],
      former: 'true',
      addressStreet: '',
      addressLocality: 'x'.repeat(500),
    };
    const save = (type: string) => {
      const result = sourceFromForm({ ...all, type }, stored, testConfig, testVocabulary);
      if (!result.ok) throw new Error(result.errors.join());
      return result.source;
    };
    expect(save('topic')).not.toMatch(/place_type|former|address|event_categories/);
    expect(save('topic')).toMatch(/^area: old-town$/m);
    expect(save('topic')).toMatch(/^location:$/m);
    for (const type of ['event', 'event-series']) {
      expect(save(type)).toContain('event_categories:\n  - festival\n');
      expect(save(type)).not.toMatch(/place_type|address/);
    }
    // An event series can end, so it keeps the mark of a place. An event that happens once can't.
    expect(save('event-series')).toContain('\nformer: true\n');
    expect(save('event')).not.toContain('former');
    // The fields of a place count again, with their problems.
    expect(() => save('place')).toThrow('address locality must be');
    // An unknown kind has none of them, so only the kind is wrong.
    expect(() => save('castle')).toThrow(/^type must be one of: [a-z, -]+$/);
  });

  it('reports every frontmatter problem', () => {
    const result = sourceFromForm(
      { ...fields, title: '', placeType: 'castle', lat: '10', lng: '10' },
      stored,
      testConfig,
      testVocabulary,
    );
    expect(result).toEqual({
      ok: false,
      errors: [
        'title is required',
        'place_type "castle" is not in this site\'s place types',
        "location is outside this site's map bounds",
      ],
    });
  });
});

describe('sourceFromForm with browser input', () => {
  it('joins the lines of a summary, so CRLF from a text area keeps the stored YAML', () => {
    expect(
      sourceFromForm(
        { ...fields, summary: 'Pancakes\r\nsince forever.' },
        stored,
        testConfig,
        testVocabulary,
      ),
    ).toEqual({ ok: true, source: stored });
  });

  it.each([
    [' \r\n Pancakes \r\n \u2028\r\n\tsince  forever. \n', 'Pancakes since  forever.'],
    ['Pancakes\u2028since forever.', 'Pancakes\u2028since forever.'],
    [' \r\n ', ''],
  ])('takes the spaces around the line breaks out of the summary %j', (summary, expected) => {
    const result = sourceFromForm({ ...fields, summary }, null, testConfig, testVocabulary);
    expect(result.ok && formFromSource(result.source).summary).toBe(expected);
  });

  it('stays fast with a long run of spaces in the summary', () => {
    const summary = `a${' '.repeat(1_000_000)}b`;
    const result = sourceFromForm({ ...fields, summary }, null, testConfig, testVocabulary);
    expect(result).toEqual({
      ok: false,
      errors: ['summary must be text of 300 characters or fewer'],
    });
  });

  it('keeps the spaces of an indented code block at the start of the body', () => {
    for (const previous of [stored, null]) {
      const result = sourceFromForm(
        { ...fields, title: 'Diner', body: '\n    code();\n' },
        previous,
        testConfig,
        testVocabulary,
      );
      expect(result.ok && result.source.endsWith('---\n\n    code();\n')).toBe(true);
    }
  });

  it('refuses a page over the length limit', () => {
    const result = sourceFromForm(
      { ...fields, body: 'x'.repeat(MAX_SOURCE_BYTES) },
      null,
      testConfig,
      testVocabulary,
    );
    expect(result).toEqual({
      ok: false,
      errors: [expect.stringMatching(/^The page is too long by about \d+ characters\. /)],
    });
  });
});

describe('the main photo in the form', () => {
  const id = 'a1'.repeat(16);
  const withPhoto = stored.replace('summary:', `main_photo: /media/${id}\nsummary:`);
  const save = (pastedMainPhoto: string, previous: string | null = stored, mainPhoto = '') =>
    sourceFromForm({ ...fields, mainPhoto, pastedMainPhoto }, previous, testConfig, testVocabulary);

  it('comes from the source and goes back without a change', () => {
    expect(formFromSource(withPhoto).mainPhoto).toBe(`/media/${id}`);
    expect(mainPhotoOf(withPhoto)).toBe(id);
    expect(formFromSource(withPhoto).pastedMainPhoto).toBe('');
    expect(save('', withPhoto, `/media/${id}`)).toEqual({ ok: true, source: withPhoto });
    expect(save(`/media/${id}`, withPhoto)).toEqual({ ok: true, source: withPhoto });
  });

  it('takes everything that people paste', () => {
    for (const text of [
      id,
      ` /media/${id} `,
      `![A mill](/media/${id})`,
      `https://anytown.example/media/${id}`,
      `main_photo: /media/${id}`,
      `http://localhost:8787/account/photos/${id}/800.webp`,
      `/media/${id}-800.webp`,
    ]) {
      const result = save(text);
      expect(result.ok && result.source, text).toContain(`\nmain_photo: /media/${id}\n`);
    }
  });

  it('goes away with an empty field and no choice', () => {
    const result = save('', withPhoto);
    expect(result.ok && mainPhotoOf(result.source)).toBeNull();
  });

  it('is the pasted one, and the chosen one once the field is empty', () => {
    const chosen = `/media/${'b2'.repeat(16)}`;
    const main = (pasted: string) => {
      const result = save(pasted, stored, chosen);
      return result.ok ? mainPhotoOf(result.source) : result.errors;
    };
    expect(main(id)).toBe(id);
    expect(main('the mill')).toHaveLength(1);
    expect(main(' ')).toBe('b2'.repeat(16));
  });

  it('shows what is wrong with a stored one in the field', () => {
    const wrong = withPhoto.replace('/media/a', '/media/%61');
    expect(formFromSource(wrong)).toMatchObject({
      mainPhoto: '',
      pastedMainPhoto: `/media/%61${id.slice(1)}`,
    });
    expect(mainPhotoOf(wrong)).toBeNull();
  });

  it('refuses a text that names no photo, or more than one', () => {
    for (const text of [
      'the mill',
      '/media/a1',
      `/media/${id} /media/${'b2'.repeat(16)}`,
      `/media/${id}A`,
      `/media/${id}_extra`,
      `/media/${id}0`,
    ])
      expect(save(text), text).toEqual({
        ok: false,
        errors: ['main_photo must be /media/ and the id of a photo'],
      });
  });

  it('is found in a source that no longer validates', () => {
    expect(mainPhotoOf(withPhoto.replace('old-town', 'gone'))).toBe(id);
    expect(mainPhotoOf(stored)).toBeNull();
    expect(mainPhotoOf('Just text')).toBeNull();
  });
});

describe('normalizeNewlines', () => {
  it('turns CRLF and CR into LF', () => {
    expect(normalizeNewlines('a\r\nb\rc\n')).toBe('a\nb\nc\n');
  });
});
