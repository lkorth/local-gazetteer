import { env } from 'cloudflare:workers';
import type { QuestionStep } from '@local-gazetteer/core';
import { allTargets, photoPath, questionPath, routesFor } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  D1AnswerRepository,
  D1PageRepository,
  D1QuestionRepository,
  D1VocabularyRepository,
  answerQuestion,
  askQuestion,
  changeAnswer,
  changeQuestion,
  createWorker,
  rebuildAll,
  submitRevision,
} from '../src/index.js';
import { ORIGIN, admin, makeDeps, revision, source } from './helpers.js';
import type { Visitor } from './http.js';
import { call, get, postForm, signedIn } from './http.js';
import { photos, uploaded } from './photo-helpers.js';

// The sitemap (decision 0029).

const SITEMAP = `${ORIGIN}/sitemap.xml`;

// Storage is reset before each test, but the cache of the edge isn't.
beforeEach(async () => {
  await caches.default.delete(SITEMAP);
});
afterEach(() => vi.restoreAllMocks());

const vocabulary = () => new D1VocabularyRepository(env.DB).load();
const request = async () =>
  makeDeps({ newId: () => crypto.randomUUID(), vocabulary: await vocabulary() });

async function publish(slug: string, fields: Record<string, string>, body = 'Words.') {
  const result = await submitRevision(await request(), revision(slug, source(fields, body)));
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, status: 'published' });
}

const listedPaths = (xml: string) =>
  [...xml.matchAll(/<loc>https:\/\/anytown\.example([^<]*)<\/loc>/g)].map(([, path]) => path!);

async function sitemap() {
  const response = await get('/sitemap.xml');
  expect(response.status).toBe(200);
  return response.text();
}

/** What a search engine may put into its index: a page that answers 200 and doesn't say noindex. */
async function isIndexable(path: string) {
  const response = await get(path);
  const type = response.headers.get('content-type') ?? '';
  if (response.status !== 200 || !type.startsWith('text/html')) return false;
  if (response.headers.get('x-robots-tag')?.includes('noindex')) return false;
  return !(await response.text()).includes('<meta name="robots" content="noindex">');
}

async function decide(id: string, action: string, visitor: Visitor) {
  const version = String((await photos().find(id))?.version);
  const sent = { action, reason: 'Not a place', version };
  expect((await postForm(`/admin/photos/${id}`, sent, { visitor })).status).toBe(303);
}

const PARK = {
  title: 'Elm Park',
  type: 'place',
  place_type: 'park',
  area: 'depot',
  tags: '[dogs, unapproved]',
};

/** A site with every kind of page, and with things that no search engine should hear of. */
async function fillSite() {
  await env.DB.prepare(
    `INSERT INTO vocabulary (kind, slug, name, position, status, replacement, created_at, updated_at)
     VALUES ('area', 'depot', 'Depot', 9, 'retired', 'old-town', '2026-01-01', '2026-01-01')`,
  ).run();
  await publish('elm-park', PARK);
  await publish('fair', { title: 'Fair', type: 'event-series', event_categories: '[festival]' });
  await publish('areas/riverside', { title: 'Riverside', type: 'description' });
  await publish('types/restaurant', { title: 'Restaurant', type: 'description' });

  const trusted = await signedIn('trusted');
  const moderator = await signedIn('moderator');
  const shown = await uploaded(trusted);
  const hidden = await uploaded(trusted);
  await decide(hidden.id, 'hide', moderator);
  const waiting = await uploaded(await signedIn('new'));
  const questions = await fillQuestions();
  await rebuildAll(await request());
  return { shown, hidden, waiting, questions };
}

/** A question in every state. The names say which ones search engines may index. */
async function fillQuestions() {
  const deps = await request();
  const newcomer = { ...admin, trustLevel: 'new' } as const;
  const ask = async (text: string, ...steps: QuestionStep[]) => {
    const about = { text, type: 'missing', section: null } as const;
    const author = steps[0] === 'approve' || steps[0] === 'reject' ? newcomer : admin;
    const asked = await askQuestion(deps, 'elm-park', about, author);
    if (asked.status !== 'stored') throw new Error(asked.status);
    for (const step of steps) {
      const question = await new D1QuestionRepository(env.DB).find(asked.id);
      const by = { actorId: admin.id, reason: 'x', region: null };
      expect(await changeQuestion(deps, question!, step, by)).toMatchObject({ status: 'changed' });
    }
    return asked.id;
  };
  const answered = await ask('Who fed the ducks?');
  const text = source(PARK, 'Ann did.');
  const { currentRevisionId } = (await new D1PageRepository(env.DB).getPage('elm-park'))!;
  const edit = revision('elm-park', text, {
    questionIds: [answered],
    baseRevisionId: currentRevisionId,
  });
  expect(await submitRevision(deps, edit)).toMatchObject({ ok: true, status: 'published' });
  // Two questions that were closed as answered without an edit. One loses its answer afterwards.
  const [told, untold] = [await ask('Who sold the boats?'), await ask('Who sank them?')];
  for (const id of [told, untold]) {
    const { status } = await answerQuestion(deps, { id, pageSlug: 'elm-park' }, 'Ann.', admin);
    expect(status).toBe('stored');
    const question = await new D1QuestionRepository(env.DB).find(id);
    const by = { actorId: admin.id, reason: '', region: null };
    const closed = await changeQuestion(deps, question!, 'close-answered', by);
    expect(closed.status).toBe('changed');
  }
  const [lost] = await new D1AnswerRepository(env.DB).published(untold);
  const by = { actorId: admin.id, reason: 'x', region: null };
  const about = { ...lost!, question: { pageSlug: 'elm-park' } };
  expect((await changeAnswer(deps, about, 'hide', by)).status).toBe('changed');
  return {
    indexed: [await ask('Who dug the pond?'), answered, told],
    others: [
      untold,
      await ask('Again?', 'close-duplicate'),
      await ask('Why?', 'close-unanswerable'),
      await ask('Where?', 'hide'),
      await ask('When?', 'withdraw'),
      await ask('How?', 'reject'),
    ],
  };
}

describe('the sitemap', () => {
  it('lists exactly what the site answers with 200 and no noindex', async () => {
    const { shown, hidden, waiting, questions } = await fillSite();
    const listed = listedPaths(await sitemap());

    const routes = routesFor(testConfig);
    const pages = await new D1PageRepository(env.DB).listPages();
    const ids = [shown.id, hidden.id, waiting.id];
    const others = [
      '/offline',
      '/search',
      '/search?q=park',
      '/login',
      '/edit',
      '/edit/elm-park',
      '/account',
      '/map/places.geojson',
      '/areas/depot',
      '/elm-park/',
      '/no-such-page',
      '/questions?type=missing',
      ...[...questions.indexed, ...questions.others].map(questionPath),
    ];
    const candidates = new Set([
      ...allTargets(routes, await vocabulary(), pages, ids).map((t) => routes.targetPath(t)),
      ...listed,
      ...others,
    ]);
    const indexable: string[] = [];
    for (const path of candidates) if (await isIndexable(path)) indexable.push(path);

    expect([...listed].sort()).toEqual(indexable.sort());
    expect(listed).toContain(photoPath(shown.id));
    expect(listed).toContain('/areas/old-town');
    expect(listed).toEqual(expect.arrayContaining(questions.indexed.map(questionPath)));
    expect(listed).toContain('/questions');
  });

  it('is XML with the date of the last published change of each wiki page', async () => {
    await publish('elm-park', { title: 'Elm Park', type: 'topic' });
    const response = await get('/sitemap.xml');
    expect(response.headers.get('content-type')).toBe('application/xml; charset=utf-8');
    const xml = await response.text();
    const page = await new D1PageRepository(env.DB).getPage('elm-park');
    expect(xml).toContain(`<loc>${ORIGIN}/elm-park</loc><lastmod>${page?.updatedAt}</lastmod>`);
    expect(xml.match(/<lastmod>/g)).toHaveLength(1);
    expect(xml).not.toMatch(/changefreq|priority/);
  });

  it('comes from the edge for an hour, under a key of its own', async () => {
    await publish('elm-park', { title: 'Elm Park', type: 'topic' });
    const first = await get('/sitemap.xml');
    expect(first.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
    const stored = await caches.default.match(SITEMAP);
    expect(stored?.headers.get('cache-control')).toBe('public, max-age=3600');
    await stored?.arrayBuffer();

    await publish('oak-park', { title: 'Oak Park', type: 'topic' });
    expect(listedPaths(await sitemap())).not.toContain('/oak-park');
    await caches.default.delete(SITEMAP);
    expect(listedPaths(await sitemap())).toContain('/oak-park');
  });

  it('stops at the limit of one file, and says so', async () => {
    const updatedAt = '2026-02-01T00:00:00.000Z';
    const many = Array.from({ length: 50_001 }, (_, i) => ({ slug: `page-${i}`, updatedAt }));
    const content = {
      pages: many,
      descriptions: [],
      areas: [],
      placeTypes: [],
      eventCategories: [],
      tags: [],
    };
    const asked = vi.spyOn(D1PageRepository.prototype, 'sitemapContent').mockResolvedValue(content);
    const warnings = vi.spyOn(console, 'warn').mockReturnValue();
    expect(listedPaths(await sitemap())).toHaveLength(50_000);
    expect(asked).toHaveBeenCalledWith(50_001);
    expect(warnings).toHaveBeenCalledWith(expect.stringContaining('50000'));
  });
});

describe('the sitemap of a site with a limit on reading', () => {
  const worker = createWorker({
    ...testConfig,
    geoGate: { read: { countries: ['US'] }, searchEngines: ['google'] },
  });
  const CRAWLER = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

  function visit(country: string, headers: Record<string, string> = {}) {
    // The server keeps the lists in memory for each bucket, so this is a bucket of its own.
    const CONTENT = new Proxy(env.CONTENT, {
      get(bucket, key) {
        const value = Reflect.get(bucket, key) as unknown;
        return typeof value === 'function' ? (value.bind(bucket) as unknown) : value;
      },
    });
    const asked = new Request(SITEMAP, {
      headers: { accept: '*/*', ...headers },
      cf: { country },
    } as RequestInit);
    return call(asked, { ...env, CONTENT }, worker);
  }
  const edgeCopy = async () => {
    const stored = await caches.default.match(SITEMAP);
    await stored?.arrayBuffer();
    return stored?.headers.get('cache-control');
  };

  beforeEach(async () => {
    const list = { fetchedAt: new Date().toISOString(), prefixes: ['192.0.2.0/24'] };
    await env.CONTENT.put('search-engines/google.json', JSON.stringify(list));
    await publish('elm-park', { title: 'Elm Park', type: 'topic' });
  });

  it('gives a refused reader no list, also with a copy at the edge', async () => {
    for (let i = 0; i < 2; i++) {
      const refused = await visit('CA');
      expect(refused.status).toBe(403);
      expect(await refused.text()).not.toContain('elm-park');
      expect((await visit('US')).status).toBe(200);
    }
    // The name alone proves nothing.
    const claimed = await visit('CA', { 'user-agent': CRAWLER, 'cf-connecting-ip': '203.0.113.9' });
    expect(claimed.status).toBe(403);
  });

  it('gives a named search engine the list', async () => {
    const response = await visit('CA', {
      'user-agent': CRAWLER,
      'cf-connecting-ip': '192.0.2.7',
    });
    expect(response.status).toBe(200);
    expect(response.headers.has('x-robots-tag')).toBe(false);
    expect(listedPaths(await response.text())).toContain('/elm-park');
  });

  it('keeps what the limit does to cache-control away from the copy at the edge', async () => {
    for (let i = 0; i < 2; i++) {
      const inside = await visit('US');
      expect(inside.headers.get('cache-control')).toBe('private, max-age=0, must-revalidate');
      expect(await edgeCopy()).toBe('public, max-age=3600');
    }
    const { cookie } = await signedIn('trusted');
    expect((await visit('CA', { cookie })).headers.get('cache-control')).toBe('no-store');
    expect(await edgeCopy()).toBe('public, max-age=3600');
  });
});
