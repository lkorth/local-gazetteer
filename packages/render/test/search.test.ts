import { EMPTY_VOCABULARY } from '@local-gazetteer/core';
import type { PageSummary, SearchFilter } from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import { renderSearch } from '../src/index.js';
import { ctx, photo } from './fixtures.js';

const { vocabulary } = ctx;

const diner: PageSummary = {
  slug: 'luckys-diner',
  title: "Lucky's <Diner>",
  type: 'place',
  area: 'old-town',
  tags: [],
  summary: 'Pancakes & coffee.',
  updatedAt: '2026-03-16T01:00:00.000Z',
};

describe('renderSearch', () => {
  it('shows the form and help before a search, with suggestions on the search box', () => {
    const out = renderSearch(ctx, { query: '', filter: {}, results: [], more: false, vocabulary });
    expect(out).toContain('<title>Search · ');
    expect(out).toContain('<meta name="robots" content="noindex">');
    expect(out).toContain('id="search-q" type="search" name="q" maxlength="200" value=""');
    expect(out).toContain('<option value="">Any kind</option>');
    expect(out).toContain('<label for="search-area">Neighborhood</label>');
    expect(out).toContain('Search finds words');
    expect(out).toContain('value="" data-suggest>');
  });

  it('keeps the query and the filters in the form', () => {
    const out = renderSearch(ctx, {
      query: 'a "b"',
      filter: { type: 'history', area: 'old-town' },
      results: [],
      more: false,
      vocabulary,
    });
    expect(out).toContain('<title>Search: a &quot;b&quot; · ');
    expect(out).toContain('value="a &quot;b&quot;"');
    expect(out).toContain('<option value="history" selected>History</option>');
    expect(out).toContain('<option value="old-town" selected>Old Town</option>');
  });

  it('marks matches, escapes text, and falls back to the summary', () => {
    const out = renderSearch(ctx, {
      query: 'pancakes',
      filter: {},
      results: [
        { page: diner, snippet: '<b>\uE000Pancakes\uE001</b> & more' },
        { page: { ...diner, slug: 'b', area: undefined }, snippet: 'no match here' },
        { page: { ...diner, slug: 'c', summary: undefined }, snippet: '' },
        { page: { ...diner, slug: 'd', former: true }, snippet: '' },
        { page: { ...diner, slug: 'e', type: 'event-series', former: true }, snippet: '' },
      ],
      more: false,
      vocabulary,
    });
    expect(out).toContain('5 pages match:');
    expect(out).toContain('<span class="result-meta">Place · Former · Old Town</span>');
    expect(out).toContain('<span class="result-meta">Event series · Ended · Old Town</span>');
    expect(out).toContain(
      '<li><a href="/luckys-diner">Lucky&#39;s &lt;Diner&gt;</a> <span class="result-meta">Place · Old Town</span><p>&lt;b&gt;<mark>Pancakes</mark>&lt;/b&gt; &amp; more</p></li>',
    );
    expect(out).toContain(
      '<span class="result-meta">Place</span><p>Pancakes &amp; coffee.</p></li>',
    );
    expect(out).toContain('<span class="result-meta">Place · Old Town</span></li>');
  });

  it('shows the main photo next to the words, and nothing in place of a missing one', () => {
    const { id, width, height, widths } = photo;
    const result = { page: diner, snippet: '' };
    const out = renderSearch(ctx, {
      query: 'pancakes',
      filter: {},
      results: [
        { ...result, photo: { id, width, height, widths } },
        { ...result, page: { ...diner, slug: 'b' } },
      ],
      more: false,
      vocabulary,
    });
    expect(out).toMatch(
      /<li class="has-photo"><div><a href="\/luckys-diner">.*?<\/p><\/div><picture>.*?alt="".*?<\/picture><\/li><li><a href="\/b">/,
    );
    expect(out).toContain(`srcset="/media/${id}-320.webp"`);
    expect(out.match(/<picture>/g)).toHaveLength(1);
  });

  it('shows a matched address above the excerpt or the summary, escaped', () => {
    const address = '112 \uE000Hill\uE001 <Street>';
    const out = renderSearch(ctx, {
      query: 'hill',
      filter: {},
      results: [
        { page: diner, snippet: 'no match here', address },
        { page: { ...diner, slug: 'b' }, snippet: 'Up the \uE000hill\uE001', address },
      ],
      more: false,
      vocabulary,
    });
    const line = '</span><p>112 <mark>Hill</mark> &lt;Street&gt;</p>';
    expect(out).toContain(`${line}<p>Pancakes &amp; coffee.</p></li>`);
    expect(out).toContain(`${line}<p>Up the <mark>hill</mark></p></li>`);
  });

  it('counts one match and says when only the best matches show', () => {
    const one = renderSearch(ctx, {
      query: 'x',
      filter: {},
      results: [{ page: diner, snippet: '' }],
      more: false,
      vocabulary,
    });
    expect(one).toContain('One page matches:');
    expect(one).not.toContain('Add words');
    const more = renderSearch(ctx, {
      query: 'x',
      filter: {},
      results: [{ page: diner, snippet: '' }],
      more: true,
      vocabulary,
    });
    expect(more).toContain('Top 1 matches:');
    expect(more).toContain('Add words to narrow the search.');
  });

  it('ends the results with a way to add a page, with the words as its title', () => {
    const search = (query: string, filter = {}) =>
      renderSearch(ctx, {
        query,
        filter,
        results: [{ page: diner, snippet: '' }],
        more: true,
        vocabulary,
      });
    const line = (href: string) =>
      `</p>\n<p class="hint">Can’t find it? <a href="${href}">Add a page</a></p>\n</main>`;
    expect(search('Moon & Stars')).toContain(line('/edit?title=Moon%20%26%20Stars'));
    // The form looks on the whole site, so it finds a page that the filter hides.
    expect(search('Moon', { type: 'history' })).toContain(line('/edit?title=Moon'));
    // A page can't have these titles, so the form starts empty.
    expect(search('!!')).toContain(line('/edit'));
    expect(search('Areas')).toContain(line('/edit'));
  });

  it('offers to create a page when nothing matches and the words make a slug', () => {
    const none = renderSearch(ctx, {
      query: 'Moon & Stars',
      filter: {},
      results: [],
      more: false,
      vocabulary,
    });
    expect(none).toContain('No pages match <q>Moon &amp; Stars</q>.');
    expect(none).toContain(
      'href="/edit?title=Moon%20%26%20Stars">Create a page called Moon &amp; Stars</a>',
    );
    const symbols = renderSearch(ctx, {
      query: '!!',
      filter: {},
      results: [],
      more: false,
      vocabulary,
    });
    expect(symbols).not.toContain('Create a page');
    for (const out of [none, symbols]) expect(out).not.toContain('Can’t find it?');
  });

  it('offers no page at a reserved path, such as the list of areas', () => {
    const out = renderSearch(ctx, {
      query: 'Areas',
      filter: {},
      results: [],
      more: false,
      vocabulary,
    });
    expect(out).toContain('No pages match');
    expect(out).not.toContain('Create a page');
  });

  it('has only the quiet line when a filter hides the matches, because the page can exist', () => {
    const out = renderSearch(ctx, {
      query: 'Lucky Diner',
      filter: { type: 'history' },
      results: [],
      more: false,
      vocabulary,
    });
    expect(out).toContain('No pages match');
    expect(out).not.toContain('Create a page');
    expect(out).toContain('Can’t find it? <a href="/edit?title=Lucky%20Diner">Add a page</a>');
  });

  it('has one search box, with none in the header', () => {
    const out = renderSearch(ctx, { query: '', filter: {}, results: [], more: false, vocabulary });
    expect(out).not.toContain('site-search');
    expect(out.match(/type="search"/g)).toHaveLength(1);
    expect(out).toContain('<form class="search-form" role="search" aria-label="Search pages"');
    expect(out).toContain('<nav aria-label="Site">');
  });

  it('folds the filters, and opens them while one is in use', () => {
    const filters = (filter: SearchFilter) =>
      renderSearch(ctx, { query: 'x', filter, results: [], more: false, vocabulary });
    expect(filters({})).toContain('<details class="search-filters">\n<summary>Filters</summary>');
    expect(filters({ type: 'history' })).toContain('<details class="search-filters" open>');
    expect(filters({ area: 'old-town' })).toContain('<details class="search-filters" open>');
  });

  it('offers no "Description" as a kind of page', () => {
    const out = renderSearch(ctx, { query: '', filter: {}, results: [], more: false, vocabulary });
    expect(out).not.toContain('Description</option>');
  });

  it.each([
    ['areas/old-town', 'Neighborhood'],
    ['types/park', 'Place type'],
    ['events/festival', 'Event category'],
    ['tags/dogs', 'Tag'],
  ])('says what the description page %s describes', (slug, kind) => {
    const out = renderSearch(ctx, {
      query: 'x',
      filter: {},
      results: [{ page: { ...diner, slug, type: 'description', area: undefined }, snippet: '' }],
      more: false,
      vocabulary,
    });
    expect(out).toContain(`<span class="result-meta">${kind}</span>`);
  });

  it('has no area filter when the locality has no areas', () => {
    const out = renderSearch(ctx, {
      query: '',
      filter: {},
      results: [],
      more: false,
      vocabulary: EMPTY_VOCABULARY,
    });
    expect(out).not.toContain('search-area');
    expect(out).not.toContain('href="/areas"');
  });
});

describe('renderSearch for a visitor who searches too often', () => {
  const out = renderSearch(ctx, {
    query: 'mill',
    filter: { type: 'history', area: 'old-town' },
    results: [],
    more: false,
    vocabulary: null,
  });

  it('says to wait, and never that nothing matches', () => {
    expect(out).toContain('Too many searches came from your network in the last minute.');
    expect(out).not.toContain('No pages match');
    expect(out).not.toContain('Can’t find it?');
  });

  it('keeps the query and both filters in the form', () => {
    expect(out).toContain('value="mill"');
    expect(out).toContain('<option value="history" selected>History</option>');
    expect(out).toContain('<input type="hidden" name="area" value="old-town">');
  });
});
