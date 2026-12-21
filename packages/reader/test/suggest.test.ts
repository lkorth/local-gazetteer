import { describe, expect, it } from 'vitest';
import { moveActive, parseSuggestions, suggestUrl } from '../src/index.js';

describe('suggestUrl', () => {
  it('asks with a trimmed, lower-case query', () => {
    expect(suggestUrl('  Lucky’s   DINER ')).toBe('/search/suggest?q=lucky%E2%80%99s%20diner');
  });

  it('waits for at least two letters or digits', () => {
    expect(suggestUrl('')).toBeNull();
    expect(suggestUrl('a')).toBeNull();
    expect(suggestUrl('a !?')).toBeNull();
    expect(suggestUrl('é1')).toBe('/search/suggest?q=%C3%A91');
  });
});

describe('parseSuggestions', () => {
  const good = {
    title: 'Elm Park',
    path: '/elm-park',
    kind: 'Place',
    excerpt: [
      ['the ', false],
      ['elm', true],
    ],
  };

  it('keeps well-formed suggestions', () => {
    expect(parseSuggestions({ results: [good] })).toEqual([good]);
  });

  it('drops anything with the wrong shape', () => {
    expect(parseSuggestions(null)).toEqual([]);
    expect(parseSuggestions({})).toEqual([]);
    expect(parseSuggestions({ results: 'x' })).toEqual([]);
    expect(
      parseSuggestions({
        results: [
          null,
          { ...good, title: 1 },
          { ...good, kind: undefined },
          { ...good, excerpt: 'x' },
          { ...good, excerpt: [['x', 'yes']] },
          { ...good, excerpt: ['x'] },
          good,
        ],
      }),
    ).toEqual([good]);
  });

  it('drops a path that leads off this site', () => {
    for (const path of [
      'https://evil.example/',
      '//evil.example',
      '/\\evil.example',
      // Browsers drop tabs and line breaks from a URL before they read it.
      '/\t/evil.example',
      '/\n/evil.example',
      '/\r/evil.example',
      'javascript:x',
      'elm-park',
      7,
    ])
      expect(parseSuggestions({ results: [{ ...good, path }] }), String(path)).toEqual([]);
  });
});

describe('moveActive', () => {
  it('enters the list from the text box at either end', () => {
    expect(moveActive(-1, 1, 3)).toBe(0);
    expect(moveActive(-1, -1, 3)).toBe(2);
  });

  it('moves within the list and leaves it at either end', () => {
    expect(moveActive(0, 1, 3)).toBe(1);
    expect(moveActive(2, -1, 3)).toBe(1);
    expect(moveActive(2, 1, 3)).toBe(-1);
    expect(moveActive(0, -1, 3)).toBe(-1);
  });

  it('stays in the text box when the list is empty', () => {
    expect(moveActive(-1, 1, 0)).toBe(-1);
  });
});
