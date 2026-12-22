import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { D1PageRepository, approveRevision, rebuildAll, submitRevision } from '../src/index.js';
import { SEARCH_LIMIT } from '../src/search-routes.js';
import { makeDeps, revision, source } from './helpers.js';
import { call, get } from './http.js';

const newcomer = {
  id: 'system',
  trustLevel: 'new',
  publishedEditCount: 0,
  status: 'active',
} as const;

async function publish(
  slug: string,
  fields: Record<string, string>,
  body = '',
  deps = makeDeps({ newId: () => crypto.randomUUID() }),
) {
  const result = await submitRevision(deps, revision(slug, source(fields, body)), {
    render: false,
  });
  if (!result.ok) throw new Error(result.errors.join(', '));
  return result;
}

/** The search page for a query. Each test uses its own words, because the edge cache outlives a test. */
async function search(query: string, extra = '') {
  const response = await get(`/search?q=${encodeURIComponent(query)}${extra}`);
  return { response, html: await response.text() };
}

/** Suggestions for a query, as the reader script gets them. */
async function suggest(query: string) {
  const response = await get(`/search/suggest?q=${encodeURIComponent(query)}`);
  return { response, body: (await response.json()) as { results: Record<string, unknown>[] } };
}

function resultSlugs(html: string): string[] {
  const list = html.slice(html.indexOf('<ol class="search-results">'));
  return [...list.matchAll(/<li><a href="\/([^"]+)">/g)].map((m) => m[1] ?? '');
}

describe('search', () => {
  it('finds a page by a word of its text, marks the match and links to the page', async () => {
    await publish(
      'luckys-diner',
      { title: "Lucky's Diner", type: 'place', area: 'old-town' },
      'Pancakes since forever. Next to [[Elm Park]].',
    );
    const { response, html } = await search('pancake');
    expect(response.status).toBe(200);
    expect(resultSlugs(html)).toEqual(['luckys-diner']);
    expect(html).toContain('<mark>Pancakes</mark> since forever. Next to Elm Park.');
    expect(html).toContain('<span class="result-meta">Place · Old Town</span>');
    expect(html).toContain('One page matches');
  });

  it('puts an exact title first, then title matches before text matches', async () => {
    await publish(
      'mill-history',
      { title: 'Mill history', type: 'history' },
      'The gristmill ran until 1952.',
    );
    await publish('gristmill', { title: 'Gristmill', type: 'place' }, 'Now a museum.');
    await publish('gristmill-pond', { title: 'Gristmill pond', type: 'place' }, 'Ducks.');
    expect(resultSlugs((await search('gristmill')).html)).toEqual([
      'gristmill',
      'gristmill-pond',
      'mill-history',
    ]);
  });

  it('needs every word to match', async () => {
    await publish('red-barn', { title: 'Red barn', type: 'place' }, 'Hay and owls.');
    await publish('blue-barn', { title: 'Blue barn', type: 'place' }, 'Hay.');
    expect(resultSlugs((await search('barn owls')).html)).toEqual(['red-barn']);
  });

  it('finds summaries and tags, and shows the summary when the text has no match', async () => {
    await publish(
      'feed-store',
      { title: 'Feed store', type: 'place', summary: 'Seed and saddlery.', tags: '[dogs, horses]' },
      'Open Mondays.',
    );
    const bySummary = await search('saddlery');
    expect(resultSlugs(bySummary.html)).toEqual(['feed-store']);
    expect(bySummary.html).toContain('<p>Seed and saddlery.</p>');
    expect(resultSlugs((await search('dogs')).html)).toEqual(['feed-store']);
    // Nobody approved this tag.
    expect(resultSlugs((await search('horses')).html)).toEqual([]);
  });

  it('replaces the row of an edited page', async () => {
    const deps = makeDeps();
    await publish('bakery', { title: 'Bakery', type: 'place' }, 'Sourdough daily.', deps);
    await publish('bakery', { title: 'Bakery', type: 'place' }, 'Rye on Fridays.', deps);
    expect(resultSlugs((await search('sourdough')).html)).toEqual([]);
    expect(resultSlugs((await search('rye fridays')).html)).toEqual(['bakery']);
  });

  it('leaves out pending and rejected edits until an approval', async () => {
    const deps = makeDeps();
    await publish('water-tower', { title: 'Water tower', type: 'place' }, 'Painted green.', deps);
    const pending = await submitRevision(
      deps,
      {
        ...revision(
          'water-tower',
          source({ title: 'Water tower', type: 'place' }, 'Painted with a zeppelin.'),
        ),
        author: newcomer,
      },
      { render: false },
    );
    if (!pending.ok) throw new Error('not stored');
    expect(resultSlugs((await search('zeppelin')).html)).toEqual([]);
    await approveRevision(deps, pending.revisionId);
    expect(resultSlugs((await search('zeppelin painted')).html)).toEqual(['water-tower']);
  });

  it('filters by kind of page and area, and ignores unknown filters', async () => {
    await publish(
      'elm-park',
      { title: 'Elm Park', type: 'place', area: 'riverside' },
      'Picnic tables.',
    );
    await publish('picnic-history', { title: 'Picnic history', type: 'history' }, 'Since 1900.');
    expect(resultSlugs((await search('picnic', '&type=history')).html)).toEqual(['picnic-history']);
    expect(resultSlugs((await search('picnic', '&area=riverside')).html)).toEqual(['elm-park']);
    const unknown = await search('picnic', '&type=castle&area=nowhere');
    expect(resultSlugs(unknown.html)).toHaveLength(2);
    expect(unknown.html).toContain('<option value="history">History</option>');
    expect((await search('picnic', '&type=history')).html).toContain(
      '<option value="history" selected>History</option>',
    );
  });

  it('escapes page text in snippets', async () => {
    await publish(
      'code-club',
      { title: 'Code club', type: 'topic' },
      'Learn `<script>alert(1)</script>` with kazoos & friends.',
    );
    const { html } = await search('kazoos');
    expect(html).toContain(
      '&lt;script&gt;alert(1)&lt;/script&gt; with <mark>kazoos</mark> &amp; friends.',
    );
    expect(html).not.toContain('<script>alert');
  });

  it('treats search syntax as plain words and survives hostile queries', async () => {
    await publish('quarry', { title: 'Quarry', type: 'place' }, 'Swimming is not allowed.');
    for (const query of [
      'quarry OR x',
      'title:quarry',
      '"quarry',
      'quarry*',
      'NEAR(quarry)',
      '-quarry',
      '^quarry',
    ]) {
      const { response } = await search(query);
      expect(response.status, query).toBe(200);
    }
    expect(resultSlugs((await search('title:quarry')).html)).toEqual([]);
    expect(resultSlugs((await search('"quarry')).html)).toEqual(['quarry']);
    const long = await search(`quarry ${'x'.repeat(5000)}`);
    expect(long.response.status).toBe(200);
  });

  it('shows help without a query, and offers to create a page when nothing matches', async () => {
    const empty = await search('');
    expect(empty.html).toContain('Search finds words in the title');
    expect(empty.html).not.toContain('search-results');
    const symbols = await search('?!');
    expect(symbols.html).toContain('No pages match <q>?!</q>.');
    expect(symbols.html).not.toContain('Create a page');
    const none = await search('Moon Landing');
    expect(none.html).toContain(
      '<a class="button" href="/edit/moon-landing">Create a page called Moon Landing</a>',
    );
  });

  it('shows the best matches only, and asks for more words', async () => {
    for (let i = 0; i <= SEARCH_LIMIT; i++)
      await publish(`hydrant-${i}`, { title: `Hydrant ${i}`, type: 'place' }, 'A fire hydrant.');
    const { html } = await search('hydrant');
    expect(resultSlugs(html)).toHaveLength(SEARCH_LIMIT);
    expect(html).toContain(`The best ${SEARCH_LIMIT} matches`);
    expect(html).toContain('Add words to narrow the search.');
  });

  it('is a reading page: nothing inline, not indexed by search engines, cached briefly', async () => {
    const { response, html } = await search('nothing-here-yet');
    expect(response.headers.get('content-security-policy')).toContain(
      'script-src https://anytown.example/assets/;',
    );
    expect(response.headers.get('cache-control')).toBe('public, max-age=60');
    expect(response.headers.get('x-robots-tag')).toBe('noindex');
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/);
  });

  it('answers HEAD from the cache with headers only', async () => {
    await publish('bandstand', { title: 'Bandstand', type: 'place' }, 'Painted in 1910.');
    await search('bandstand');
    const response = await call(
      new Request('https://anytown.example/search?q=bandstand', { method: 'HEAD' }),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
  });

  it('serves a repeated query from the edge cache, keyed by the normalized query', async () => {
    await publish('silo', { title: 'Silo', type: 'place' }, 'Grain silo with murals.');
    expect(resultSlugs((await search('murals')).html)).toEqual(['silo']);
    await env.DB.prepare('DELETE FROM search_documents').run();
    expect(resultSlugs((await search('  murals ')).html)).toEqual(['silo']);
    expect(resultSlugs((await search('murals', '&utm=x')).html)).toEqual(['silo']);
  });

  it('fills the index again in rebuildAll', async () => {
    const deps = makeDeps();
    await publish('gazebo', { title: 'Gazebo', type: 'place' }, 'Band concerts on Sundays.', deps);
    await env.DB.prepare('DELETE FROM search_documents').run();
    await rebuildAll(deps);
    expect(resultSlugs((await search('concerts sundays')).html)).toEqual(['gazebo']);
  });

  it('never empties the index while it rebuilds, and keeps publishes made meanwhile', async () => {
    const deps = makeDeps({ newId: () => crypto.randomUUID() });
    await publish('gazebo', { title: 'Gazebo', type: 'place' }, 'Band concerts.', deps);
    await publish('fountain', { title: 'Fountain', type: 'place' }, 'Built in 1931.', deps);
    const counts: number[] = [];
    let first = true;
    // Runs before each write of the rebuild, after it read the pages.
    const db = new Proxy(env.DB, {
      get(target, property) {
        if (property !== 'batch') {
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        }
        return async (statements: D1PreparedStatement[]) => {
          const row = await target
            .prepare('SELECT count(*) AS n FROM page_search')
            .first<{ n: number }>();
          counts.push(row?.n ?? 0);
          if (first) {
            first = false;
            await publish('kiosk', { title: 'Kiosk', type: 'place' }, 'Sells maps.', deps);
            await publish(
              'gazebo',
              { title: 'Gazebo', type: 'place' },
              'Band concerts and fireworks.',
              deps,
            );
          }
          return target.batch(statements);
        };
      },
    });
    await new D1PageRepository(db).rebuildSearchIndex();
    expect(counts.length).toBeGreaterThan(0);
    expect(counts.every((n) => n > 0)).toBe(true);
    expect(resultSlugs((await search('sells maps')).html)).toEqual(['kiosk']);
    expect(resultSlugs((await search('fireworks')).html)).toEqual(['gazebo']);
  });

  it('removes the rows of pages that no longer exist when it rebuilds', async () => {
    await env.DB.prepare(
      "INSERT INTO search_documents (slug, revision_id, title, summary, tags, body) VALUES ('ghost', 'r', 'Ghost', '', '', 'Haunted')",
    ).run();
    const indexed = async () =>
      Promise.all(
        ['page_search', 'page_suggest'].map(async (table) => {
          const row = await env.DB.prepare(
            `SELECT count(*) AS n FROM ${table} WHERE ${table} MATCH 'haunted'`,
          ).first<{ n: number }>();
          return row?.n;
        }),
      );
    expect(await indexed()).toEqual([1, 1]);
    await new D1PageRepository(env.DB).rebuildSearchIndex();
    expect(await indexed()).toEqual([0, 0]);
  });

  it('matches other forms of a word in the full search', async () => {
    await publish(
      'reading-room',
      { title: 'Reading room', type: 'place' },
      'Two libraries share it.',
    );
    expect(resultSlugs((await search('library')).html)).toEqual(['reading-room']);
  });

  it('links from the 404 page of a free slug to a search for its words', async () => {
    const html = await (await get('/old-oak-tree')).text();
    expect(html).toContain(
      '<a href="/search?q=old%20oak%20tree">Search for pages about old oak tree</a>',
    );
  });
});

describe('search suggestions', () => {
  it('answers with titles, paths, kinds and a marked excerpt, best first', async () => {
    await publish(
      'cider-mill',
      { title: 'Cider mill', type: 'place', area: 'old-town' },
      'Pressing apples since 1890.',
    );
    await publish(
      'orchard-walk',
      { title: 'Orchard walk', type: 'guide' },
      'Ends at the cider mill and its apples.',
    );
    const { response, body } = await suggest('Cider');
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('cache-control')).toBe('public, max-age=60');
    expect(body.results).toEqual([
      { title: 'Cider mill', path: '/cider-mill', kind: 'Place · Old Town', excerpt: [] },
      {
        title: 'Orchard walk',
        path: '/orchard-walk',
        kind: 'Guide',
        excerpt: [
          ['Ends at the ', false],
          ['cider', true],
          [' mill and its apples.', false],
        ],
      },
    ]);
  });

  it('finds words in the text by their beginning, at most a few', async () => {
    for (let i = 0; i < 10; i++)
      await publish(`trail-${i}`, { title: `Trail ${i}`, type: 'place' }, 'Wildflowers in spring.');
    const { body } = await suggest('wildfl');
    expect(body.results).toHaveLength(6);
  });

  it('finds a word partway through, where the stemmed index would not', async () => {
    await publish('market-hall', { title: 'Market hall', type: 'place' }, 'Shopping on Saturdays.');
    for (const partial of ['shopp', 'shoppi', 'shoppin', 'shopping'])
      expect((await suggest(partial)).body.results, partial).toHaveLength(1);
    // The full search stems, so it finds the page with the whole word only.
    expect(resultSlugs((await search('shopping')).html)).toEqual(['market-hall']);
    expect(resultSlugs((await search('shoppin')).html)).toEqual([]);
  });

  it('answers an empty list for a query with no words', async () => {
    expect((await suggest('!!')).body).toEqual({ results: [] });
  });

  it('waits for two letters or digits, so one letter never scans the index', async () => {
    await publish('quarry', { title: 'Quarry', type: 'place' }, 'Swimming is a bad idea.');
    expect((await suggest('a')).body).toEqual({ results: [] });
    expect((await suggest('a!')).body).toEqual({ results: [] });
    expect((await suggest('qu')).body.results).toHaveLength(1);
  });

  it('shares one cache entry for every case and spacing of a query', async () => {
    await publish('weathervane', { title: 'Weathervane', type: 'place' }, 'A copper rooster.');
    expect((await suggest('rooster')).body.results).toHaveLength(1);
    await env.DB.prepare('DELETE FROM search_documents').run();
    expect((await suggest('  ROOSTER ')).body.results).toHaveLength(1);
  });
});

describe('script policy', () => {
  it('allows scripts only from the assets path of the origin that served the page', async () => {
    const response = await get('/search?q=policy', { origin: 'http://192.168.1.5:8787' });
    const policy = response.headers.get('content-security-policy') ?? '';
    expect(policy).toContain('script-src http://192.168.1.5:8787/assets/;');
    expect(policy).not.toContain("'unsafe-inline'");
  });
});
