import type { PlaceSymbol } from '@local-gazetteer/core';
import { PLACE_SYMBOLS, withEntry } from '@local-gazetteer/core';
import { testVocabulary } from '@local-gazetteer/core/testing';
import { describe, expect, it } from 'vitest';
import { renderPlaceTypeIndex, renderTag } from '../src/index.js';
import { placeSymbol } from '../src/icons.js';
import { ctx, summaries } from './fixtures.js';

const symbols = Object.keys(PLACE_SYMBOLS) as PlaceSymbol[];

describe('placeSymbol', () => {
  it('has a drawing of its own for each symbol, hidden from screen readers', () => {
    const drawings = [...symbols, undefined].map((s) => String(placeSymbol(s)));
    for (const svg of drawings) {
      expect(svg).toMatch(/ d="M[-\d. a-zA-Z]+"/);
      expect(svg).toContain('aria-hidden="true"');
    }
    const paths = drawings.map((svg) => / d="([^"]+)"/.exec(svg)?.[1]);
    expect(new Set(paths).size).toBe(drawings.length);
  });

  it('shows beside each group and place type, with a dot for one that has none', () => {
    const type = testVocabulary.placeTypes[1];
    if (!type) throw new Error('no place type');
    const vocabulary = withEntry(testVocabulary, { ...type, kind: 'place-type', symbol: 'park' });
    const out = renderPlaceTypeIndex({ ...ctx, vocabulary }, summaries);
    expect(out).toMatch(/symbol--park"[^\n]*<a href="\/types\/park">/);
    expect(out).toMatch(/symbol--dot"[^\n]*<a href="\/types\/restaurant">/);
  });

  it('shows beside each page of a list that has places, and in no other list', () => {
    const tag = { slug: 'fair', name: 'fair' };
    const mixed = renderTag(ctx, { tag, pages: summaries });
    expect(mixed.match(/<li class="has-symbol">/g)).toHaveLength(summaries.length);
    const topics = renderTag(ctx, { tag, pages: summaries.filter((p) => !p.placeType) });
    expect(topics).toContain('Annual Fair');
    expect(topics).not.toContain('symbol');
  });
});
