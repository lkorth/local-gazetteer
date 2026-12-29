import type { TrustLevel } from '@local-gazetteer/core';
import { RESERVED_SLUGS, isSimilarTitle, isValidSlug } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { D1PageRepository, createApp, submitRevision } from '../src/index.js';
import { contentSecurityPolicy } from '../src/security-headers.js';
import { ORIGIN, makeDeps, revision, source } from './helpers.js';
import type { RequestOptions, Visitor } from './http.js';
import { get, signedIn } from './http.js';

let id = 0;

async function publish(slug: string, title: string, body = 'Text.'): Promise<void> {
  const deps = makeDeps({ newId: () => `rev-${++id}` });
  const text = source({ title: JSON.stringify(title), type: 'place' }, body);
  expect(await submitRevision(deps, revision(slug, text))).toMatchObject({ ok: true });
}

/** A first version by a new account, which waits for review. */
async function propose(slug: string, title: string): Promise<string> {
  await signedIn('new', { id: 'u-newcomer' });
  const newcomer = { id: 'u-newcomer', trustLevel: 'new' as TrustLevel, publishedEditCount: 0 };
  const result = await submitRevision(
    makeDeps({ newId: () => `rev-${++id}` }),
    revision(slug, source({ title, type: 'place' }, 'Text.'), {
      author: { ...newcomer, status: 'active' },
    }),
  );
  expect(result).toMatchObject({ ok: true, status: 'pending' });
  return `rev-${id}`;
}

const add = (title: string, options: RequestOptions) =>
  get(`/edit?title=${encodeURIComponent(title)}`, options);

/** The answer that opens the editor with the title filled in. */
async function expectEditor(response: Response, slug: string, title: string) {
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe(`/edit/${slug}?title=${encodeURIComponent(title)}`);
}

let visitor: Visitor;
beforeEach(async () => {
  visitor = await signedIn();
});
afterEach(() => vi.restoreAllMocks());

describe('the page that adds a page', () => {
  it('asks for the title, and is a dynamic page like the editor', async () => {
    const response = await get('/edit', { visitor });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-security-policy')).toBe(contentSecurityPolicy(ORIGIN));
    expect(response.headers.get('referrer-policy')).toBe('same-origin');
    const html = await response.text();
    expect(html).toContain('<h1>Add a page</h1>');
    expect(html).toContain('<a href="/edit" aria-current="page">Add a page</a>');
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).not.toContain('aria-invalid');
  });

  it('sends a signed-out visitor to sign in and back, with the title', async () => {
    expect((await get('/edit')).headers.get('location')).toBe('/login?next=%2Fedit');
    const response = await add('  Café & Bar ', {});
    expect(response.status).toBe(303);
    const next = new URL(response.headers.get('location') ?? '', ORIGIN).searchParams.get('next');
    expect(next).toBe('/edit?title=Caf%C3%A9%20%26%20Bar');
    // Someone who is signed in already goes on from the sign-in page.
    const back = await get(`/login?next=${encodeURIComponent(next ?? '')}`, { visitor });
    expect(back.headers.get('location')).toBe(next);
    await expectEditor(await get(next ?? '', { visitor }), 'cafe-bar', 'Café & Bar');
  });

  it('sends a signed-out visitor from the editor with a title that the sign-in keeps', async () => {
    const nextFrom = async (path: string) => {
      const response = await get(path);
      expect(response.status).toBe(303);
      return new URL(response.headers.get('location') ?? '', ORIGIN).searchParams.get('next') ?? '';
    };
    // The sign-in refuses a path with a plain backslash.
    const next = await nextFrom('/edit/ac-dc?title=AC\\DC&more=1');
    expect(next).toBe('/edit/ac-dc?title=AC%5CDC');
    const back = await get(`/login?next=${encodeURIComponent(next)}`, { visitor });
    expect(back.headers.get('location')).toBe(next);
    // The address goes into the email.
    const long = await nextFrom(`/edit/a?title=${'a'.repeat(5000)}`);
    expect(long).toBe(`/edit/a?title=${'a'.repeat(200)}`);
    expect(await nextFrom('/edit/elm-park')).toBe('/edit/elm-park');
    // The title of a description page comes from the vocabulary.
    expect(await nextFrom('/edit/types/park?title=Other')).toBe('/edit/types/park');
  });

  it('opens the editor with the title filled in', async () => {
    const response = await add('Blue Heron Bakery', { visitor });
    await expectEditor(response, 'blue-heron-bakery', 'Blue Heron Bakery');
    const editor = await get(response.headers.get('location') ?? '', { visitor });
    const html = await editor.text();
    expect(html).toContain('<h1>Create “Blue Heron Bakery”</h1>');
    expect(html).toContain('value="Blue Heron Bakery"');
    expect(html).toContain('action="/edit/blue-heron-bakery"');
    expect(html).not.toContain('aria-current');
  });

  it.each([
    ['   ', 'Type a title for the page.', ''],
    ['?!', 'This title needs at least one letter from a to z', '?!'],
    ['Пекарня', 'This title needs at least one letter from a to z', 'Пекарня'],
    ['Events', 'This title would give the page the web address “/events”', 'Events'],
    ['Areas', 'This title would give the page the web address “/areas”', 'Areas'],
    ['Account', 'This title would give the page the web address “/account”', 'Account'],
  ])('says what to do about the title %j, and keeps it', async (title, problem, kept) => {
    const response = await add(title, { visitor });
    expect(response.status).toBe(422);
    const html = await response.text();
    expect(html).toContain(`<a href="#f-title">${problem}`);
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain(`value="${kept}"`);
  });

  it('escapes and shortens the title', async () => {
    const html = await (await add('"><script>alert(1)</script>', { visitor })).text();
    expect(html).not.toContain('<script>alert');
    const long = await add(`A${'b'.repeat(5000)}`, { visitor });
    await expectEditor(long, `a${'b'.repeat(99)}`, `A${'b'.repeat(199)}`);
  });
});

describe('the slugs that a page cannot have', () => {
  it('include the first part of every route', () => {
    const { routes } = createApp(testConfig);
    const first = new Set(routes.map(({ path }) => path.split('/')[1] ?? '').filter(isValidSlug));
    // If Hono changes how it lists the routes, this does not pass with an empty list.
    expect(first).toContain('edit');
    expect([...first].filter((slug) => !RESERVED_SLUGS.has(slug))).toEqual([]);
  });
});

describe('a title that the site has already', () => {
  it('leads to the page and to its editor, and does not start a new page', async () => {
    await publish('luckys-diner', "Lucky's Diner");
    const response = await add('LUCKYS diner', { visitor });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('The page “Lucky&#39;s Diner” already exists');
    expect(html).toContain('<a href="/luckys-diner">View the page</a>');
    expect(html).toContain('<a href="/edit/luckys-diner">Edit the page</a>');
    expect(html).toContain('value="LUCKYS diner"');
  });

  it('says that a first version waits for review', async () => {
    const revisionId = await propose('elm-park', 'Elm Park');
    const html = await (await add('Elm Park', { visitor })).text();
    expect(html).toContain('Someone has already written this page');
    expect(html).toContain('href="/edit/elm-park/history"');
    expect(html).toContain('href="/edit/elm-park?title=Elm%20Park">Write a new version anyway</a>');

    // A rejected one is no reason to stop anybody.
    await env.DB.prepare("UPDATE revisions SET status = 'rejected' WHERE id = ?")
      .bind(revisionId)
      .run();
    await expectEditor(await add('Elm Park', { visitor }), 'elm-park', 'Elm Park');
  });
});

describe('pages with a similar title', () => {
  beforeEach(async () => {
    await publish('elm-street-park', 'Elm Street Park');
    // The words are in the text only, so this page is no candidate.
    await publish('mayor', 'The Mayor', 'Opened Elm Park.');
  });

  it('are shown first, with a way to go on', async () => {
    const response = await add('Elm Park', { visitor });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('Is it one of these?');
    expect(html).toContain('<a href="/elm-street-park">Elm Street Park</a>');
    expect(html).not.toContain('The Mayor');
    expect(html).toContain(
      'href="/edit/elm-park?title=Elm%20Park">No, create a page called Elm Park</a>',
    );
    expect(html).toContain('value="Elm Park"');
  });

  it.each([
    ['Luckys', "Lucky's Diner"],
    ['Water Towers', 'The Old Water Tower'],
    ['Bakeries', 'Baker'],
    ['Farm', "Farmer's Market"],
    ['Cafe\u0301 Ole', 'Café Olé Bar'],
    ['Кофейня 24', 'Кофейня'],
  ])('are found for %j: %j', async (typed, title) => {
    await publish('a-stored-page', title);
    expect(isSimilarTitle(typed, title)).toBe(true);
    const html = await (await add(typed, { visitor })).text();
    expect(html).toContain('Is it one of these?');
    expect(html).toContain('<a href="/a-stored-page">');
  });

  it('are found for the longest titles too', async () => {
    await publish('a-stored-page', 'Zephyr');
    const words = ['zephyrs', ...[...'abcdefg'].map((letter) => letter.repeat(26))];
    const title = words.join(' ');
    expect(title.length).toBeLessThanOrEqual(200);
    const log = vi.spyOn(console, 'error');
    expect(await (await add(title, { visitor })).text()).toContain('<a href="/a-stored-page">');
    await expectEditor(await add('x'.repeat(200), { visitor }), 'x'.repeat(100), 'x'.repeat(200));
    expect(log).not.toHaveBeenCalled();
  });

  it('are found without reading the text of the pages for an excerpt', async () => {
    const [found] = await new D1PageRepository(env.DB).search('"street"', '', {}, 5, {
      snippetWords: 0,
    });
    expect(found).toMatchObject({ page: { slug: 'elm-street-park' }, snippet: '' });
  });

  it('do not stop anyone who is at the limit for searches', async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const bindings = { ...env, SEARCH_LIMITER: { limit } } as unknown as typeof env;
    await expectEditor(await add('Elm Park', { visitor, bindings }), 'elm-park', 'Elm Park');
    expect(limit).toHaveBeenCalledOnce();
  });

  it('do not stop anyone when the search fails, and the title is not logged', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await env.DB.prepare('DROP TABLE page_suggest').run();
    await expectEditor(await add('Elm Park', { visitor }), 'elm-park', 'Elm Park');
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls.flat().map(String).join(' ')).not.toMatch(/elm/i);
  });
});
