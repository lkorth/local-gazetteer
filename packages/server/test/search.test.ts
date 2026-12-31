import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { findEntry } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import {
  D1PageRepository,
  D1VocabularyRepository,
  approveRevision,
  createApp,
  rebuildAll,
  retireEntry,
  saveEntry,
  submitRevision,
} from '../src/index.js';
import { SEARCH_LIMIT } from '../src/search-routes.js';
import { ORIGIN, admin, makeDeps, revision, source } from './helpers.js';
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
    await approveRevision(deps, pending.revisionId, admin);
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

  it('calls the page of an area or a tag by what it describes, never "Description"', async () => {
    await publish('areas/old-town', { title: 'Old Town', type: 'description' }, 'Cobblestones.');
    await publish('tags/dogs', { title: 'dogs', type: 'description' }, 'Cobblestones too.');
    const { html } = await search('cobblestones');
    expect(html).toContain('<span class="result-meta">Neighborhood</span>');
    expect(html).toContain('<span class="result-meta">Tag</span>');
    expect(html).not.toContain('Description');
    const { body } = await suggest('cobblestones');
    expect(body.results.map((r) => r.kind).sort()).toEqual(['Neighborhood', 'Tag']);
  });

  it('shows every kind of page for an old link that filters by description pages', async () => {
    await publish('areas/old-town', { title: 'Old Town', type: 'description' }, 'Cobblestones.');
    await publish('paving', { title: 'Paving', type: 'history' }, 'Cobblestones since 1900.');
    const { response, html } = await search('cobblestones', '&type=description');
    expect(response.status).toBe(200);
    expect(resultSlugs(html)).toHaveLength(2);
    expect(html).not.toContain('<details class="search-filters" open>');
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
      '<a class="button" href="/edit?title=Moon%20Landing">Create a page called Moon Landing</a>',
    );
  });

  it('shows the best matches only, and asks for more words', async () => {
    for (let i = 0; i <= SEARCH_LIMIT; i++)
      await publish(`hydrant-${i}`, { title: `Hydrant ${i}`, type: 'place' }, 'A fire hydrant.');
    const { html } = await search('hydrant');
    expect(resultSlugs(html)).toHaveLength(SEARCH_LIMIT);
    expect(html).toContain(`Top ${SEARCH_LIMIT} matches`);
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

  it('says that a place has closed, as the search page does', async () => {
    const fields = { title: 'Bijou', type: 'place', area: 'old-town', former: 'true' };
    await publish('bijou', fields, 'One screen.');
    const { body } = await suggest('Bijou');
    expect(body.results.map((r) => r.kind)).toEqual(['Place · Former · Old Town']);
    expect(await (await get('/search?q=screen')).text()).toContain('Place · Former · Old Town');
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

describe('names of place types and event categories in search', () => {
  const vocabulary = () => new D1VocabularyRepository(env.DB);
  const change = () => ({ actorId: 'system', now: new Date(), newId: () => crypto.randomUUID() });
  async function found(slug: string) {
    const entry = findEntry(await vocabulary().load(), slug);
    if (!entry) throw new Error(slug);
    return { entry, version: (await vocabulary().version(entry.entry)) ?? '' };
  }
  async function deps() {
    const { vocabulary: current, version } = await vocabulary().loadForChange();
    const publish = makeDeps({ vocabulary: current, newId: () => crypto.randomUUID() });
    return { publish, vocabulary: vocabulary(), version };
  }
  async function rename(slug: string, name: string) {
    const { entry, version } = await found(slug);
    await saveEntry(await deps(), entry, { ...entry.entry, name }, version, change());
  }
  async function retire(slug: string, replacement: string | null) {
    const { entry, version } = await found(slug);
    await retireEntry(await deps(), entry, replacement, version, change());
  }
  const kinds = async (slug: string) =>
    (
      await env.DB.prepare('SELECT kinds FROM search_documents WHERE slug = ?')
        .bind(slug)
        .first<{ kinds: string }>()
    )?.kinds;

  it('finds a page by them, after a page with the word in its title', async () => {
    await publish('luckys', { title: "Lucky's", type: 'place', place_type: 'restaurant' });
    await publish('guide', { title: 'Restaurant guide', type: 'guide' });
    await publish('fair', { title: 'Fair', type: 'event', event_categories: '[meeting]' });
    expect(resultSlugs((await search('restaurants')).html)).toEqual(['guide', 'luckys']);
    // Suggestions do not stem, so the index holds the plural too.
    expect((await suggest('restaurants')).body.results).toMatchObject([{ path: '/luckys' }]);
    expect(resultSlugs((await search('public meetings')).html)).toEqual(['fair']);
  });

  it('follows every type of a page through a new name, retirement and return', async () => {
    const both = { type: 'place', place_type: 'park', other_place_types: '[restaurant]' };
    await publish('beer-garden', { title: 'Beer garden', ...both });
    expect(await kinds('beer-garden')).toBe('Park Parks Restaurant Restaurants');
    await rename('types/park', 'Green');
    expect(await kinds('beer-garden')).toBe('Green Greens Restaurant Restaurants');
    await retire('types/park', 'restaurant');
    expect(await kinds('beer-garden')).toBe('Restaurant Restaurants');
    // The retired type moves along when its replacement retires.
    await retire('types/restaurant', null);
    expect(await kinds('beer-garden')).toBe('');
    await rename('types/park', 'Meadow');
    expect(await kinds('beer-garden')).toBe('Meadow Meadows');
  });

  it('follows an event category the same way, and a rebuild writes the same row', async () => {
    await publish('fair', { title: 'Fair', type: 'event', event_categories: '[festival]' });
    await rename('events/festival', 'Fete');
    expect(await kinds('fair')).toBe('Fete Fetes');
    await retire('events/festival', 'meeting');
    expect(await kinds('fair')).toBe('Public meeting Public meetings');
    await env.DB.prepare('DELETE FROM search_documents').run();
    await new D1PageRepository(env.DB).rebuildSearchIndex();
    expect(await kinds('fair')).toBe('Public meeting Public meetings');
  });
});

describe('addresses in search', () => {
  const place = (title: string, address: string) => ({ title, type: 'place', address });
  const uniqueDeps = () => makeDeps({ newId: () => crypto.randomUUID() });
  const indexed = async (slug: string) =>
    (
      await env.DB.prepare('SELECT address FROM search_documents WHERE slug = ?')
        .bind(slug)
        .first<{ address: string }>()
    )?.address;

  it('finds a place by street, by number and street, and by the start of the street', async () => {
    await publish('diner', place('Diner', '{ street: 112 Hill Street }'), 'Pancakes.');
    await publish('church', place('Church', '{ street: 215 Hill Street }'), 'A steeple.');
    expect(resultSlugs((await search('Hill Street')).html).sort()).toEqual(['church', 'diner']);
    for (const query of ['112 Hill Street', '112 hill st', 'diner hill']) {
      expect(resultSlugs((await search(query)).html), query).toEqual(['diner']);
      expect((await suggest(query)).body.results, query).toMatchObject([{ path: '/diner' }]);
    }
    expect((await suggest('hil')).body.results).toHaveLength(2);
    expect(resultSlugs((await search('113 Hill Street')).html)).toEqual([]);
  });

  it('shows the address with the match marked, above the words of the text', async () => {
    const fields = { ...place('Kiln', '{ street: 7 Potter Lane }'), summary: 'Mugs and bowls.' };
    await publish('kiln', fields, 'Clay is sold by the bag.');
    const item = async (query: string) =>
      /<\/span>(.*?)<\/li>/.exec((await search(query)).html.split('search-results')[1] ?? '')?.[1];
    expect(await item('potter lane')).toBe(
      '<p>7 <mark>Potter</mark> <mark>Lane</mark></p><p>Mugs and bowls.</p>',
    );
    expect(await item('potter clay')).toBe(
      '<p>7 <mark>Potter</mark> Lane</p><p><mark>Clay</mark> is sold by the bag.</p>',
    );
    expect(await item('clay')).toBe('<p><mark>Clay</mark> is sold by the bag.</p>');
  });

  it('shows the address in a suggestion instead of the text', async () => {
    await publish('loom', place('Loom', '{ street: 9 Weaver Row }'), 'Near the weaver statue.');
    const excerpt = async (query: string) => (await suggest(query)).body.results[0]?.excerpt;
    expect(await excerpt('weav')).toEqual([
      ['9 ', false],
      ['Weaver', true],
      [' Row', false],
    ]);
    expect(await excerpt('statue')).toEqual([
      ['Near the weaver ', false],
      ['statue', true],
      ['.', false],
    ]);
  });

  it('escapes the address, and its text cannot make marks', async () => {
    const street = '"3 <b>Cooper</b> \uE000Alley\uE001 & Yard"';
    await publish('barrels', place('Barrels', `{ street: ${street} }`));
    const { html } = await search('cooper');
    expect(html).toContain('<p>3 &lt;b&gt;<mark>Cooper</mark>&lt;/b&gt; Alley &amp; Yard</p>');
  });

  it('finds another locality by its name, but no postal code and no shared locality', async () => {
    const other = '{ street: 5 Quince Road, locality: Otherville, postal_code: "00002" }';
    await publish('far-farm', place('Far farm', other));
    await publish('near-farm', place('Near farm', '{ street: 6 Quince Road }'));
    const { html } = await search('quince otherville');
    expect(resultSlugs(html)).toEqual(['far-farm']);
    expect(html).toContain('<p>5 <mark>Quince</mark> Road, <mark>Otherville</mark></p>');
    expect(resultSlugs((await search('00002')).html)).toEqual([]);
    expect(resultSlugs((await search('anytown')).html)).toEqual([]);
  });

  describe('with the locality at the end', () => {
    // The configuration of the other tests has no region and no postal code.
    const app = createApp({
      ...testConfig,
      address: { region: 'XX', postalCode: '00000', country: 'US' },
    });
    const ask = (path: string, query: string) =>
      call(new Request(`${ORIGIN}${path}?q=${encodeURIComponent(query)}`), env, app);
    const found = async (query: string) => resultSlugs(await (await ask('/search', query)).text());
    const suggested = async (query: string) => {
      const response = await ask('/search/suggest', query);
      const { results } = (await response.json()) as { results: { path: string }[] };
      return results.map((r) => r.path.slice(1));
    };

    it('finds a place by its full address', async () => {
      await publish('bakery', place('Bakery', '{ street: 14 Mercer Street }'), 'Rye bread.');
      await publish('tailor', place('Tailor', '{ street: 16 Mercer Street }'), 'Hems.');
      for (const query of [
        '14 Mercer Street, Anytown',
        '14 Mercer Street, Anytown, XX 00000',
        '14 MERCER ST ANYTOWN XX',
      ]) {
        expect(await found(query), query).toEqual(['bakery']);
        expect(await suggested(query), query).toEqual(['bakery']);
      }
      expect(await found('18 Mercer Street, Anytown')).toEqual([]);
      const html = await (await ask('/search', 'mercer street, anytown xx')).text();
      expect(html).toContain('<p>14 <mark>Mercer</mark> <mark>Street</mark></p>');
    });

    it('works with a configuration that has no address', async () => {
      await publish('cobbler', place('Cobbler', '{ street: 3 Awl Street }'));
      expect(resultSlugs((await search('3 Awl Street, Anytown')).html)).toEqual(['cobbler']);
      expect((await suggest('3 Awl Street, Anytown')).body.results).toHaveLength(1);
      expect(resultSlugs((await search('3 Awl Street, Anytown, XX')).html)).toEqual([]);
    });

    it('keeps the suggestion while someone types the locality', async () => {
      await publish('smithy', place('Smithy', '{ street: 21 Bellows Street }'));
      const query = '21 bellows street, anytown, xx 00000';
      for (const end of [18, 20, 23, 26, 29, 32, query.length])
        expect(await suggested(query.slice(0, end)), query.slice(0, end)).toEqual(['smithy']);
      // The search page looks for the words as they stand.
      expect(await found('21 bellows street, anyt')).toEqual([]);
    });

    it('looks for the other words only in addresses, and for all of them everywhere', async () => {
      await publish('reading-room', { title: 'Reading room', type: 'topic' }, 'Lamps in Anytown.');
      await publish('lamps', { title: 'Lamps', type: 'topic' }, 'Oil and wick.');
      await publish('lamp-shop', place('Shop', '{ street: 2 Lamps Yard }'));
      expect((await found('lamps anytown')).sort()).toEqual(['lamp-shop', 'reading-room']);
    });

    it('finds an address in another locality, with the region but not with its postal code', async () => {
      const other = '{ street: 5 Medlar Road, locality: Otherville, postal_code: "00002" }';
      await publish('medlars', place('Medlars', other));
      expect(await found('5 Medlar Road, Otherville, XX')).toEqual(['medlars']);
      expect(await found('5 Medlar Road, Otherville, XX 00002')).toEqual([]);
    });

    it('puts the page about a street first', async () => {
      const text = 'Brick fronts, porches and old maples line the way to the school. '.repeat(6);
      const about = `${text} It is the oldest street of Anytown.`;
      await publish('sexton-street', { title: 'Sexton Street', type: 'place' }, about);
      await publish('bell', place('Bell', '{ street: 1 Sexton Street }'), text);
      await publish('rope', place('Rope', '{ street: 2 Sexton Street }'));
      for (let i = 0; i < 8; i++)
        await publish(`other-${i}`, { title: `Other ${i}`, type: 'topic' }, text);
      for (const query of ['Sexton Street, Anytown', 'sexton st anytown']) {
        expect((await found(query))[0], query).toBe('sexton-street');
        expect(await suggested(query), query).toEqual(['sexton-street', 'rope', 'bell']);
      }
    });

    it('answers a query with FTS5 syntax', async () => {
      await publish('mason', place('Mason', '{ street: 8 Chisel Street }'), 'Marble.');
      for (const query of [
        'chisel")) OR (body : ("marble, Anytown',
        'NEAR(chisel marble) : ^* - AND NOT, Anytown',
        'title : (chisel) OR *, Anytown")',
      ]) {
        expect((await ask('/search', query)).status, query).toBe(200);
        expect(await found(query), query).toEqual([]);
        expect(await suggested(query), query).toEqual([]);
      }
      expect(await found('"8 chisel" (street*) : ^Anytown")')).toEqual(['mason']);
    });
  });

  it('puts the page about a street above the places on it, and those above a mention', async () => {
    // Pages of the length of the Anytown pages, because the ranking counts a match for less on a
    // page that is much longer than the average.
    const text = 'Brick fronts, porches and old maples line the way to the school. '.repeat(6);
    const summary = 'It climbs from the square.';
    await publish('tanner-street', { title: 'Tanner Street', type: 'place', summary }, text);
    await publish('hides', place('Hides', '{ street: 1 Tanner Street }'), text);
    await publish('stub', place('Stub', '{ street: 2 Tanner Street }'));
    await publish('walk', { title: 'A walk', type: 'guide' }, `${text} Go up Tanner Street.`);
    // A word that most pages have hardly counts, so most pages have neither.
    for (let i = 0; i < 8; i++)
      await publish(`other-${i}`, { title: `Other ${i}`, type: 'topic' }, text);
    const order = ['tanner-street', 'stub', 'hides', 'walk'];
    // The second query is no exact title, so only the weights decide.
    for (const query of ['Tanner Street', 'tanner str']) {
      expect(resultSlugs((await search(query)).html), query).toEqual(order);
      expect((await suggest(query)).body.results.map((r) => r.path)).toEqual(
        order.map((slug) => `/${slug}`),
      );
    }
  });

  it('follows a new address and its removal, but not an edit that waits', async () => {
    const deps = uniqueDeps();
    const edit = (address: string | null, author: typeof admin | typeof newcomer = admin) =>
      submitRevision(
        deps,
        {
          ...revision(
            'forge',
            source({ title: 'Forge', type: 'place', ...(address ? { address } : {}) }, 'Iron.'),
          ),
          author,
        },
        { render: false },
      );
    await edit('{ street: 4 Smith Way }');
    expect(await indexed('forge')).toBe('4 Smith Way');
    await edit('{ street: 8 Anvil Court }');
    expect(resultSlugs((await search('smith way')).html)).toEqual([]);
    expect(resultSlugs((await search('anvil court')).html)).toEqual(['forge']);

    const pending = await edit('{ street: 9 Bellows Path }', newcomer);
    if (!pending.ok) throw new Error('not stored');
    expect(await indexed('forge')).toBe('8 Anvil Court');
    expect(resultSlugs((await search('bellows')).html)).toEqual([]);
    await approveRevision(deps, pending.revisionId, admin);
    expect(resultSlugs((await search('bellows path')).html)).toEqual(['forge']);

    await edit(null);
    expect(await indexed('forge')).toBe('');
    expect((await suggest('bellows')).body.results).toEqual([]);
  });

  it('writes the same address again in a rebuild', async () => {
    const deps = uniqueDeps();
    const address = '{ street: 5 Quince Road, locality: Otherville, postal_code: "00002" }';
    await publish('far-farm', place('Far farm', address), '', deps);
    await publish('no-address', { title: 'No address', type: 'place' }, '', deps);
    await env.DB.prepare('DELETE FROM search_documents').run();
    await rebuildAll(deps);
    expect(await indexed('far-farm')).toBe('5 Quince Road, Otherville');
    expect(await indexed('no-address')).toBe('');
  });
});
