import { env } from 'cloudflare:workers';
import { testConfig } from '@local-gazetteer/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  D1AccountRepository,
  D1HiddenVersions,
  D1PageRepository,
  R2HtmlStore,
  answerQuestion,
  approveRevision,
  askQuestion,
  createApp,
  rebuildAll,
  submitRevision,
} from '../src/index.js';
import { ORIGIN, admin, makeDeps, revision, source, waitingKeys } from './helpers.js';
import type { Visitor } from './http.js';
import { call, get, postForm, signedIn } from './http.js';
import { uploaded } from './photo-helpers.js';

// Hiding the text of old versions (decision 0031).

afterEach(() => vi.restoreAllMocks());

/** Exists only in the text, the title and the summary of versions that get hidden. */
const SECRET = 'Quillfeather';
const SLUG = 'elm-park';

const repo = () => new D1PageRepository(env.DB);
const hidden = () => new D1HiddenVersions(env.DB);
const deps = () => makeDeps({ newId: () => crypto.randomUUID() });
const topic = (body: string, title = 'Elm Park', type = 'topic') => source({ title, type }, body);
const asAuthor = (id: string) =>
  ({ id, trustLevel: 'new', publishedEditCount: 0, status: 'active' }) as const;

/** Publishes as the system, or sends an edit that waits. Returns the id. */
async function edit(
  body: string,
  {
    by,
    slug = SLUG,
    title,
    type,
    summary,
  }: { by?: string; slug?: string; title?: string; type?: string; summary?: string } = {},
): Promise<string> {
  const result = await submitRevision(
    deps(),
    revision(slug, topic(body, title, type), {
      author: by === undefined ? admin : asAuthor(by),
      ...(summary === undefined ? {} : { summary }),
    }),
  );
  if (!result.ok) throw new Error(result.errors.join());
  return result.revisionId;
}

const pathOf = (id: string) => `/admin/versions/${id}`;
const open = async (path: string, visitor: Visitor | null) => (await get(path, { visitor })).text();

/** What a browser without scripts sends from the form with this action. */
function formIn(html: string, action: 'hide' | 'show' | 'read' = 'hide'): [string, string][] {
  const form = html
    .split('<form')
    .find((part) => part.includes(`name="action" value="${action}"`))
    ?.split('</form>')[0];
  if (!form) throw new Error(`The page has no form to ${action}`);
  return [...form.matchAll(/<input ([^>]*)>/g)].flatMap(([, input = '']): [string, string][] => {
    const name = /name="([^"]*)"/.exec(input)?.[1] ?? '';
    const value = /value="([^"]*)"/.exec(input)?.[1] ?? '';
    return input.includes('type="checkbox"') && !input.includes(' checked') ? [] : [[name, value]];
  });
}

const ticked = (html: string) =>
  formIn(html).flatMap(([name, value]) => (name === 'version' ? [value] : []));

async function sendForm(path: string, visitor: Visitor | null, form: [string, string][]) {
  const headers = new Headers({
    'content-type': 'application/x-www-form-urlencoded',
    origin: ORIGIN,
  });
  if (visitor) headers.set('cookie', visitor.cookie);
  const body = new URLSearchParams(form);
  return call(new Request(`${ORIGIN}${path}`, { method: 'POST', headers, body }));
}

/** Opens the page of a version and hides everything that it offers, except one version. */
async function hideAll(visitor: Visitor, id: string, reason = 'Private details', except = '') {
  const html = await open(pathOf(id), visitor);
  const form = formIn(html).filter(([name, value]) => name !== 'version' || value !== except);
  const response = await sendForm(pathOf(id), visitor, [...form, ['reason', reason]]);
  return { status: response.status, html: await response.text(), offered: ticked(html) };
}

const isHidden = async (id: string) => (await repo().getRevision(id))?.hidden === true;
const statusOf = async (id: string) => (await repo().getRevision(id))?.status;
const inQueue = async () =>
  (await repo().pendingRevisions(10, { withoutProtected: false })).map((r) => r.id);
const stored = async (key: string) => (await new R2HtmlStore(env.CONTENT).get(key))?.html ?? '';

/** Everything that a change could leave in the database. */
const everything = async () =>
  JSON.stringify(
    (
      await env.DB.batch([
        env.DB.prepare('SELECT id, status, hidden FROM revisions ORDER BY rowid'),
        env.DB.prepare('SELECT id, action, target FROM audit_log ORDER BY rowid'),
        env.DB.prepare('SELECT key FROM render_queue'),
        env.DB.prepare('SELECT * FROM site_version'),
      ])
    ).map((r) => r.results),
  );

/** Runs `between` right after the next request read this, as if another request came in between. */
function during<T extends object>(
  target: T,
  method: keyof T & string,
  between: () => Promise<unknown>,
  skip = 0,
) {
  const original = target[method] as (...args: unknown[]) => Promise<unknown>;
  let calls = 0;
  const spy = vi
    .spyOn(target as Record<string, (...args: unknown[]) => Promise<unknown>>, method)
    .mockImplementation(async function (this: unknown, ...args) {
      const isNow = calls++ === skip;
      const result = await original.apply(this, args);
      if (isNow) {
        spy.mockRestore();
        await between();
      }
      return result;
    });
}

describe('the text of a hidden version', () => {
  /** Every route, once for each id. */
  function routesOf(method: string, ids: readonly string[]): string[] {
    const values: Record<string, string> = { entry: 'areas/old-town', kind: 'area' };
    const paths = createApp(testConfig)
      .routes.filter((route) => route.method === method)
      .flatMap(({ path }) =>
        ids.flatMap((id) =>
          [SLUG, 'new-page', 'areas/old-town'].map((slug) =>
            path
              .replace(/:file\{\[0-9a-f\][^}]*\}/, `${'a'.repeat(32)}-400.webp`)
              .replace(/:file\{[^}]*\}/, '400.webp')
              .replace(/:(\w+)(?:\{.*?\}(?=\/|$))?/g, (_, name: string) =>
                name === 'slug' ? slug : name === 'id' ? id : (values[name] ?? id),
              ),
          ),
        ),
      );
    // After the parameters, because the pattern of a slug has a star too.
    return [...new Set(paths)].filter((path) => !path.includes('*'));
  }
  /** The catch-all route answers these. */
  const READERS = [
    '/',
    '/recent',
    '/map/places.geojson',
    '/sitemap.xml',
    '/areas/old-town',
    `/${SLUG}`,
    '/new-page',
    `/edit/${SLUG}/no-such-page`,
  ];
  /** The start of the secret word, because the page of a search repeats what someone searched for. */
  const START = SECRET.slice(0, -3);

  /** Published without the checks of today, like a version from an older release. */
  async function publishBySql(slug: string, text: string): Promise<string> {
    const id = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO revisions (id, page_slug, parent_revision_id, author_id, source, summary, status, created_at, published_at)
         SELECT ?1, slug, current_revision_id, 'system', ?3, '', 'published', '2026-06-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z'
         FROM pages WHERE slug = ?2`,
      ).bind(id, slug, text),
      env.DB.prepare('UPDATE pages SET current_revision_id = ? WHERE slug = ?').bind(id, slug),
    ]);
    return id;
  }

  /**
   * Pages whose history has the text in every kind of version. One edit without the text waits, and it
   * started from a version that has it.
   */
  async function prepare() {
    const author = await signedIn('new', { id: 'u-author', name: 'Kim' });
    const waits = await signedIn('new', { id: 'u-waits', name: 'Ann' });
    const restores = await signedIn('new', { id: 'u-restores', name: 'Bob' });
    const moderator = await signedIn('moderator');
    const first = await edit('Green.');
    const draft = await edit(`Call ${SECRET}. Plover.`, { by: author.id, summary: `By ${SECRET}` });
    await repo().rejectRevision(draft, {
      id: crypto.randomUUID(),
      reviewerId: admin.id,
      region: null,
      at: '2026-06-02T00:00:00.000Z',
    });
    const inFields = { title: `Elm Park of ${SECRET}`, type: 'topic', summary: `By ${SECRET}` };
    const secretResult = await submitRevision(
      deps(),
      revision(SLUG, source(inFields, `Green.\n\nCall ${SECRET}. Plover.`), {
        summary: `Added ${SECRET}`,
      }),
    );
    if (!secretResult.ok) throw new Error(secretResult.errors.join());
    const secret = secretResult.revisionId;
    const replaced = await edit(`One ${SECRET}.`, { by: author.id, summary: `${SECRET} 1` });
    const waiting = await edit(`Two ${SECRET}.`, { by: author.id, summary: `${SECRET} 2` });
    const visible = await edit('Green.\n\nPlover and heron.', { by: waits.id, summary: 'Birds' });
    const unknownField = await publishBySql(
      SLUG,
      source({ title: 'Elm Park', type: 'topic', nickname: SECRET }, 'Green.\n\nPlover.'),
    );
    const clean = await edit('Green.\n\nPlover.', { summary: 'Took it out' });
    const path = `/edit/${SLUG}/revisions/${secret}/restore`;
    await postForm(path, { base_revision_id: clean }, { visitor: restores });
    const restored = (await inQueue()).at(-1) ?? '';
    expect(await open(`/edit/${SLUG}/revisions/${restored}`, null)).toContain(SECRET);

    const unpublished = await edit(`Three ${SECRET}.`, {
      by: author.id,
      slug: 'new-page',
      title: `The garden of ${SECRET}`,
      summary: `${SECRET} 3`,
    });
    const area = { slug: 'areas/old-town', title: 'Old Town', type: 'description' };
    await edit('Old.', area);
    const ofArea = await edit(`Old. ${SECRET}.`, area);
    await edit('Old, still.', area);

    const details = { text: 'Who planted it?', type: 'missing', section: null } as const;
    const asked = await askQuestion(deps(), SLUG, details, admin);
    if (asked.status !== 'stored') throw new Error(asked.status);
    const given = await answerQuestion(
      deps(),
      { id: asked.id, pageSlug: SLUG },
      'The gardener.',
      admin,
    );
    if (given.status !== 'stored') throw new Error(given.status);
    const photo = await uploaded(author);

    const visitors: Record<string, Visitor | null> = {
      stranger: null,
      author,
      'someone whose edit waits': waits,
      'trusted editor': await signedIn('trusted'),
      moderator,
    };
    const all = [
      ...[draft, secret, replaced, waiting, unknownField],
      ...[restored, unpublished, ofArea],
    ];
    return {
      visitors,
      moderator,
      secret,
      replaced,
      waiting,
      visible,
      clean,
      unpublished,
      ofArea,
      question: asked.id,
      all,
      ids: [first, clean, visible, ...all, asked.id, given.id, photo.id, author.id, 'x1'],
    };
  }
  type Prepared = Awaited<ReturnType<typeof prepare>>;

  /** Hides everything that has the text, as a moderator who reads the list does it. */
  async function hideSecrets({ moderator, secret, unpublished, ofArea, visible }: Prepared) {
    for (const id of [secret, unpublished, ofArea])
      expect((await hideAll(moderator, id, 'Private details', visible)).status).toBe(200);
  }

  /** Asks every route, and names each answer that has the text. */
  async function leaks(prepared: Prepared): Promise<string[]> {
    const { visitors, ids, secret, waiting, visible, clean, question } = prepared;
    const found = new Set<string>();
    const look = async (who: string, what: string, response: Response) => {
      const text = (await response.text()) + JSON.stringify([...response.headers]);
      if (text.includes(SECRET)) found.add(`${who}: ${what}`);
      return response.status;
    };
    const generic = (path: string) => ids.reduce((p, id) => p.replaceAll(id, ':id'), path);
    // Every parameter that a page without an id reads. A new one belongs here.
    const query = `?q=${START}&title=Elm&page=${SLUG}&question=${question}&show=waiting&about=${SLUG}`;
    for (const [who, visitor] of Object.entries(visitors)) {
      const paths = [...routesOf('GET', ids), ...READERS];
      for (const path of paths) {
        await look(who, `GET ${generic(path)}`, await get(path, { visitor }));
        if (generic(path) !== path) continue;
        for (const search of [query, '?q=plover'])
          await look(who, `GET ${path}?`, await get(path + search, { visitor }));
      }
    }
    // The forms come after that, because some of them change something.
    for (const [who, visitor] of Object.entries(visitors)) {
      const mine = { title: 'Elm Park', type: 'topic', body: 'Mine.', reason: 'Because' };
      const publish = { ...mine, action: 'publish' };
      const forms: Record<string, string>[] = [
        { ...publish, base_revision_id: secret, waiting_revision_id: waiting },
        { ...publish, base_revision_id: secret, waiting_revision_id: visible },
        { ...publish, base_revision_id: secret },
        { ...publish, base_revision_id: 'x1', waiting_revision_id: waiting },
        { ...mine, action: 'preview', base_revision_id: secret },
        { ...mine, action: 'combine', base_revision_id: secret },
        { ...mine, action: 'hide', state: 'old', listed: secret, version: secret },
        { ...mine, action: 'show', state: 'old' },
        { action: 'read' },
        { ...mine, action: 'approve' },
      ];
      // Signing out ends the session, so it comes last.
      const ends = (path: string) => Number(path.includes('out'));
      for (const path of routesOf('POST', ids).sort((a, b) => ends(a) - ends(b))) {
        // Without a base, this would publish an old version that isn't hidden.
        const base: Record<string, string> = path.endsWith('/restore')
          ? { base_revision_id: secret }
          : {};
        const send = async (form: Record<string, string>) =>
          look(
            who,
            `POST ${generic(path)}`,
            await postForm(path, { ...base, ...form }, { visitor }),
          );
        // Most ids belong to something else than the route is about.
        if ((await send({})) === 404) continue;
        for (const form of forms) await send(form);
      }
      const headers = { 'content-type': 'application/json', origin: ORIGIN };
      for (const base of [secret, null]) {
        const body = JSON.stringify({ source: topic('Mine too.'), baseRevisionId: base });
        const request = new Request(`${ORIGIN}/api/pages/${SLUG}/revisions`, {
          method: 'POST',
          headers: visitor ? { ...headers, cookie: visitor.cookie } : headers,
          body,
        });
        await look(who, 'POST /api/pages/:slug/revisions', await call(request));
      }
    }
    // Otherwise the later visitors looked at another page than the earlier ones.
    if ((await repo().getPage(SLUG))?.currentRevisionId !== clean) found.add('the page changed');
    const store = new R2HtmlStore(env.CONTENT);
    for (const { key } of await store.list('html/'))
      if ((await store.get(key))?.html.includes(SECRET)) found.add(`stored: ${key}`);
    return [...found];
  }

  it('is nowhere on the site, for a stranger, the author, editors and a moderator', async () => {
    const prepared = await prepare();
    const { all, visible, question, visitors } = prepared;
    expect(routesOf('GET', ['x1'])).toEqual(
      expect.arrayContaining([
        `/edit/${SLUG}`,
        `/edit/${SLUG}/history`,
        `/edit/${SLUG}/revisions/x1`,
        `/api/pages/${SLUG}`,
        '/admin/versions/x1',
      ]),
    );
    // The text is where the walk looks for it, and the ids lead to real pages.
    expect(await open(`/edit/${SLUG}/revisions/${prepared.secret}`, null)).toContain(SECRET);
    expect(await stored('html/recent.html')).toContain(SECRET);
    for (const path of [`/questions/${question}`, `/admin/review`, `/edit/${SLUG}/history`])
      expect((await get(path, { visitor: prepared.moderator })).status, path).toBe(200);

    await hideSecrets(prepared);
    expect(await leaks(prepared)).toEqual([]);
    for (const id of all) expect(await isHidden(id), id).toBe(true);
    // The queue, and the editor of its author, had an edit that started from a hidden version.
    expect(await isHidden(visible)).toBe(false);
    expect(await statusOf(visible)).toBe('pending');
    expect(Object.keys(visitors)).toHaveLength(5);
  }, 400_000);

  it('can’t be found by a search once it’s off the page', async () => {
    // Results stay in the cache for a minute, also from one test to the next. So each search is new.
    const results = (q: string) => open(`/search?q=${q}`, null);
    const suggestions = (q: string) => open(`/search/suggest?q=${q}`, null);
    await edit('Call Wrenfield.');
    expect(await results('Wrenfield')).toContain(`href="/${SLUG}"`);
    expect(await suggestions('Wrenf')).toContain(`/${SLUG}`);
    await edit('Plover.');
    expect(await results('call+Wrenfield')).not.toContain(`href="/${SLUG}"`);
    expect(await suggestions('Wrenfie')).not.toContain(`/${SLUG}`);
  });

  /** Takes the check out of a query. */
  function forget(query: RegExp) {
    const original = env.DB.prepare.bind(env.DB);
    const forgotten = { count: 0 };
    vi.spyOn(env.DB, 'prepare').mockImplementation((sql) => {
      if (!query.test(sql) || !sql.includes('IIF(r.hidden = 1, NULL,')) return original(sql);
      forgotten.count++;
      return original(
        sql
          .replace(/IIF\(r\.hidden = 1, NULL, (r\.\w+)\)/g, '$1')
          .replaceAll('r.hidden,', '0 AS hidden,'),
      );
    });
    return forgotten;
  }

  it('is not on the page of a version either if only the query of its summary forgot the check', async () => {
    const prepared = await prepare();
    const { secret, moderator } = prepared;
    await hideSecrets(prepared);
    expect(await repo().getRevisionSummary(secret)).toMatchObject({ summary: null, hidden: true });
    // The page asks a second time, so the walk below can't notice this one.
    const forgotten = forget(/FROM revisions r JOIN users u .* WHERE r\.id = \?$/s);
    expect((await repo().getRevisionSummary(secret))?.summary).toContain(SECRET);
    for (const visitor of [null, moderator])
      expect(await open(`/edit/${SLUG}/revisions/${secret}`, visitor)).not.toContain(SECRET);
    expect(forgotten.count).toBe(3);
  });

  // The walk above is worth something only if it notices a place that forgets the check.
  it.each([
    [
      'reading a version',
      /^SELECT r\.id, r\.page_slug, r\.parent_revision_id, r\.author_id, IIF.*FROM revisions r WHERE r\.id = \?$/s,
      [
        `stranger: GET /edit/${SLUG}/revisions/:id`,
        `author: POST /edit/${SLUG}`,
        `someone whose edit waits: GET /edit/${SLUG}`,
        'moderator: GET /admin/review',
      ],
    ],
    [
      'the history',
      /WHERE r\.page_slug = \?\s+ORDER BY r\.created_at/,
      [`stranger: GET /edit/${SLUG}/history`],
    ],
    ['recent changes', /JOIN pages p ON p\.slug = r\.page_slug/, ['stored: html/recent.html']],
    ['people’s own edits', /LEFT JOIN pages p/, ['author: GET /account/edits']],
    [
      'the versions in the form',
      /WHERE r\.page_slug = \?1 ORDER BY r\.rowid$/,
      ['moderator: GET /admin/versions/:id'],
    ],
  ])(
    'would be found if %s forgot the check',
    async (_, query, places) => {
      const prepared = await prepare();
      // Stored pages are made while versions get hidden.
      const isStored = query.source.startsWith('JOIN pages');
      if (!isStored) await hideSecrets(prepared);
      const forgotten = forget(query);
      if (isStored) await hideSecrets(prepared);
      const needed = new Set(places.map((place) => place.split(':')[0]));
      const visitors = Object.fromEntries(
        Object.entries(prepared.visitors).filter(([who]) => needed.has(who) || who === 'moderator'),
      );
      const found = await leaks({ ...prepared, visitors });
      expect(forgotten.count).toBeGreaterThan(0);
      expect(found).toEqual(expect.arrayContaining(places));
    },
    400_000,
  );

  it('comes from one method, which only the page of an admin uses', async () => {
    const prepared = await prepare();
    const { secret, moderator, visitors } = prepared;
    await hideSecrets(prepared);
    const reader = await signedIn('admin');
    const page = await open(pathOf(secret), reader);
    expect(page).toContain('Read the hidden text');
    expect(page).toContain('Show this version again');
    expect(page).not.toContain(SECRET);
    const response = await sendForm(pathOf(secret), reader, formIn(page, 'read'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const html = await response.text();
    expect(html).toContain(`Call ${SECRET}.`);
    expect(html).toContain(`Added ${SECRET}`);
    expect(html).toContain('Show this version again');
    // Opening the page again shows nothing, and admins get it in no other place, either.
    for (const path of [
      `/edit/${SLUG}/history`,
      `/edit/${SLUG}/revisions/${secret}`,
      '/admin/review',
      pathOf(secret),
    ])
      expect(await open(path, reader), path).not.toContain(SECRET);
    for (const visitor of [moderator, visitors.author!])
      expect((await postForm(pathOf(secret), { action: 'read' }, { visitor })).status).toBe(403);
    for (const visitor of [visitors.author!, visitors['trusted editor']!])
      expect((await get(pathOf(secret), { visitor })).status).toBe(403);
    expect((await get(pathOf(secret))).status).toBe(303);
  });
});

describe('the pages around a hidden version', () => {
  async function hiddenSecond() {
    const moderator = await signedIn('moderator');
    const first = await edit('Green.');
    const second = await edit(`Green.\n\n${SECRET}.`, { summary: SECRET });
    const third = await edit('Green.\n\nShady.');
    const result = await hideAll(moderator, second);
    expect(result.status).toBe(200);
    return { moderator, first, second, third, answer: result.html };
  }

  it('keep the entry, and say who can do what', async () => {
    const { moderator, second, third, answer } = await hiddenSecond();
    expect(answer).toContain('Search engines and people’s devices can still have a copy.');
    const history = await open(`/edit/${SLUG}/history`, null);
    expect(history).toContain('A moderator hid this version.');
    expect(history).toContain(`/edit/${SLUG}/revisions/${second}`);
    const version = await open(`/edit/${SLUG}/revisions/${second}`, null);
    expect(version).toContain('A moderator hid this version.');
    expect(version).not.toContain(pathOf(second));
    expect(await open(`/edit/${SLUG}/revisions/${third}`, null)).toContain(
      'A moderator hid the version before this one, so the changes can’t be shown.',
    );
    const forModerator = await open(`/edit/${SLUG}/revisions/${second}`, moderator);
    expect(forModerator).toContain('See why this version is hidden');
    expect(await open(pathOf(second), moderator)).toContain('Private details');
  });

  it('can’t restore it, also not with a form from before', async () => {
    const { second, third } = await hiddenSecond();
    const visitor = await signedIn('trusted');
    expect(await open(`/edit/${SLUG}/revisions/${second}`, visitor)).not.toContain('/restore"');
    const response = await postForm(
      `/edit/${SLUG}/revisions/${second}/restore`,
      { base_revision_id: third },
      { visitor },
    );
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('so nobody can restore it.');
    expect((await repo().getPage(SLUG))?.currentRevisionId).toBe(third);
  });

  it('explain a conflict in the editor without its lines, and keep the text', async () => {
    const { second, third } = await hiddenSecond();
    const visitor = await signedIn('trusted');
    const form = { title: 'Elm Park', type: 'topic', body: 'My own words.', action: 'publish' };
    const response = await postForm(
      `/edit/${SLUG}`,
      { ...form, base_revision_id: second },
      { visitor },
    );
    expect(response.status).toBe(409);
    const html = await response.text();
    expect(html).toContain('A moderator hid the version that you started from');
    expect(html).toContain('My own words.');
    expect(html).toContain(`name="base_revision_id" value="${third}"`);
    expect(html).not.toContain(SECRET);
  });

  it('are no part of a choice between two versions, whatever the author does', async () => {
    await edit('Green.');
    const second = await edit(`Green.\n\n${SECRET}.`);
    const visitor = await signedIn('trusted');
    const moderator = await signedIn('moderator');
    const form = { title: 'Elm Park', type: 'topic', body: 'My own words.' };
    const post = async (changes: Record<string, string>) => {
      const sent = { ...form, base_revision_id: second, action: 'publish', ...changes };
      const response = await postForm(`/edit/${SLUG}`, sent, { visitor });
      return { status: response.status, html: await response.text() };
    };
    const third = await edit('Theirs.');
    // Until the version is hidden, the choice shows how the text was before.
    const open = await post({});
    expect(open.html).toContain(SECRET);
    const choice = /name="(choice_[^"]*)"/.exec(open.html)?.[1] ?? '';
    expect(choice).not.toBe('');
    await hideAll(moderator, second);
    for (const [action, status] of [
      ['publish', 409],
      ['combine', 409],
      ['preview', 200],
    ] as const)
      for (const value of ['mine', 'theirs', 'both', '']) {
        const { status: answer, html } = await post({ action, [choice]: value });
        expect(answer, action).toBe(status);
        expect(html, action).not.toContain(SECRET);
        expect(html, action).not.toContain('value="combine"');
        expect(html, action).toContain('My own words.');
        if (status === 200) continue;
        expect(html, action).toContain('A moderator hid the version that you started from');
        expect(html, action).toContain(`name="base_revision_id" value="${third}"`);
      }
  });

  it('start the editor of someone whose edit is based on it without a comparison', async () => {
    const author = await signedIn('new', { id: 'u-author', name: 'Kim' });
    const moderator = await signedIn('moderator');
    await edit('Green.');
    const second = await edit(`Green.\n\n${SECRET}.`);
    const waiting = await edit('My own words.', { by: author.id });
    await edit('Shady.');
    const html = await open(pathOf(second), moderator);
    const form = formIn(html).filter(([name, value]) => name !== 'version' || value !== waiting);
    expect((await sendForm(pathOf(second), moderator, [...form, ['reason', 'x']])).status).toBe(
      200,
    );

    const editor = await open(`/edit/${SLUG}`, author);
    expect(editor).toContain('My own words.');
    expect(editor).toContain('A moderator hid the version that you started from');
    expect(editor).not.toContain(SECRET);
    const queue = await open('/admin/review', moderator);
    expect(queue).toContain('A moderator hid the version that this edit started from');
    expect(queue).not.toContain(SECRET);
  });

  it('lose its summary when the first render fails, too', async () => {
    const moderator = await signedIn('moderator');
    await edit('Green.');
    const second = await edit(`${SECRET}.`, { summary: SECRET });
    await edit('Shady.');
    const html = await open(pathOf(second), moderator);
    const put = vi.spyOn(R2HtmlStore.prototype, 'put').mockRejectedValue(new Error('down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await sendForm(pathOf(second), moderator, [...formIn(html), ['reason', 'x']]);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('usually within an hour');
    expect(await waitingKeys()).toEqual(
      expect.arrayContaining(['html/index.html', 'html/recent.html']),
    );
    put.mockRestore();
    await rebuildAll(deps());
    expect(await stored('html/recent.html')).not.toContain(SECRET);
    expect(await stored('html/index.html')).not.toContain(SECRET);
  });
});

describe('the form', () => {
  it('offers the version, the later ones and the edits based on them, all checked', async () => {
    const moderator = await signedIn('moderator');
    await signedIn('new', { id: 'u-kim' });
    const first = await edit('One.');
    const second = await edit('Two.\n\nStays here.');
    const waiting = await edit('Mine.', { by: 'u-kim' });
    const third = await edit('Three.\n\nStays here.');
    const fourth = await edit('Four.\n\nStays here.');
    const html = await open(pathOf(second), moderator);
    expect(ticked(html)).toEqual([second, waiting, third]);
    expect(html).toContain('The page still has a line from this version');
    expect(html).toContain('<li>Stays here.</li>');
    expect(html).toContain('Don’t repeat the details that you’re hiding.');
    expect(ticked(await open(pathOf(first), moderator))).toEqual([first, second, waiting, third]);

    const current = await open(pathOf(fourth), moderator);
    expect(current).toContain('You can’t hide the current version');
    expect(current).not.toContain('<form class="form"');
  });

  /** Restores a version as someone whose edits wait. Returns the id of the edit. */
  async function restoreAsNew(id: string, base: string): Promise<string> {
    const visitor = await signedIn('new', { id: 'u-restores' });
    const path = `/edit/${SLUG}/revisions/${id}/restore`;
    const response = await postForm(path, { base_revision_id: base }, { visitor });
    expect(response.status).toBeLessThan(400);
    return (await inQueue()).at(-1) ?? '';
  }

  it('offers an edit that waits and restores the version or a later one, and hides it', async () => {
    const moderator = await signedIn('moderator');
    await edit('Green.');
    const second = await edit(`Green.\n\nCall ${SECRET}.`);
    const third = await edit(`Green.\n\nYou can call ${SECRET} at night.`);
    const clean = await edit('Green.');
    const restored = await restoreAsNew(second, clean);
    expect(await open(`/edit/${SLUG}/revisions/${restored}`, null)).toContain(SECRET);
    const html = await open(pathOf(second), moderator);
    expect(ticked(html)).toEqual([second, third, restored]);
    expect(html).toContain(`Has this line too: “Call ${SECRET}.”`);

    // The same page, with a restore of the version that says it in other words.
    await env.DB.prepare("UPDATE revisions SET status = 'rejected' WHERE id = ?")
      .bind(restored)
      .run();
    const later = await restoreAsNewAgain(third, clean);
    const result = await hideAll(moderator, second);
    expect(result.offered).toEqual([second, third, restored, later]);
    expect(result.status).toBe(200);
    expect(await inQueue()).toEqual([]);
    expect(await open(`/edit/${SLUG}/revisions/${restored}`, null)).not.toContain(SECRET);
    expect((await approveRevision(deps(), later, { id: 'system' })).ok).toBe(false);
  });

  async function restoreAsNewAgain(id: string, base: string): Promise<string> {
    const visitor = await signedIn('new', { id: 'u-restores-too' });
    const path = `/edit/${SLUG}/revisions/${id}/restore`;
    await postForm(path, { base_revision_id: base }, { visitor });
    return (await inQueue()).at(-1) ?? '';
  }

  it('offers every version that has one of the lines, by anyone, earlier or later', async () => {
    const moderator = await signedIn('moderator');
    for (const id of ['u-kim', 'u-ann', 'u-bob']) await signedIn('new', { id });
    const before = await edit(`Green.\n\n- Call ${SECRET}. Or not.`);
    await edit('Green.');
    const copied = await edit(`Mine.\n\nCall ${SECRET}.`, { by: 'u-kim' });
    const fine = await edit('Green. And blue.', { by: 'u-ann' });
    const inSummary = await edit('Red.', { by: 'u-bob', summary: `No: Call ${SECRET}.` });
    const chosen = await edit(`Green.\n\n---\n\nCall ${SECRET}.\n\nShady.`);
    const clean = await edit('Green.\n\nShady.');
    expect(ticked(await open(pathOf(chosen), moderator))).toEqual([
      before,
      copied,
      inSummary,
      chosen,
    ]);
    // An edit that never went live is compared with the version that it started from.
    expect(ticked(await open(pathOf(copied), moderator))).toEqual([
      before,
      copied,
      inSummary,
      chosen,
    ]);
    // Lines that the page still has say nothing about the others.
    expect(ticked(await open(pathOf(fine), moderator))).toEqual([fine]);
    expect(await isHidden(clean)).toBe(false);
  });

  it('doesn’t offer someone else’s draft of a new page only because both have the same title', async () => {
    const moderator = await signedIn('moderator');
    for (const id of ['u-kim', 'u-ann']) await signedIn('new', { id });
    const title = 'New page';
    const first = await edit(`Call ${SECRET}.`, { by: 'u-kim', slug: 'new-page', title });
    await edit('Something else.', { by: 'u-ann', slug: 'new-page', title });
    expect(ticked(await open(pathOf(first), moderator))).toEqual([first]);
  });

  it('offers what the author sent before, also if they had to start again', async () => {
    const moderator = await signedIn('moderator');
    await signedIn('new', { id: 'u-kim' });
    await edit('One.');
    const draft = await edit(`Ask ${SECRET}, the gardener.`, { by: 'u-kim' });
    await edit('Two.');
    const second = await edit(`The gardener is ${SECRET}.`, { by: 'u-kim' });
    expect((await approveRevision(deps(), second, { id: 'system' })).ok).toBe(true);
    await edit('Three.');
    expect(ticked(await open(pathOf(second), moderator))).toEqual([draft, second]);
  });

  it('finds whole lines if the version added very many', async () => {
    const moderator = await signedIn('moderator');
    await signedIn('new', { id: 'u-kim' });
    await edit('Green.');
    const many = Array.from({ length: 80 }, (_, i) => `Line \\n "${i}" of it.`);
    const second = await edit(['Green.', ...many, `\tCall ${SECRET} \\o/`].join('\n'));
    await edit('Green.');
    const copied = await edit(`Mine.\nCall ${SECRET} \\o/`, { by: 'u-kim' });
    const html = await open(pathOf(second), moderator);
    expect(ticked(html)).toEqual([second, copied]);
    expect(html).toContain(`Has this line too: “Call ${SECRET} \\o/”`);
  });

  it('hides only what is checked, and rejects an edit that waits with the ones before it', async () => {
    const moderator = await signedIn('moderator');
    await signedIn('new', { id: 'u-kim' });
    await edit('One.');
    const replaced = await edit('Mine.', { by: 'u-kim' });
    const waiting = await edit('Mine again.', { by: 'u-kim' });
    const html = await open(pathOf(waiting), moderator);
    expect(ticked(html)).toEqual([replaced, waiting]);
    const form = formIn(html).filter(([name, value]) => name !== 'version' || value !== replaced);
    expect((await sendForm(pathOf(waiting), moderator, [...form, ['reason', 'x']])).status).toBe(
      200,
    );
    expect([await isHidden(replaced), await isHidden(waiting)]).toEqual([false, true]);
    expect([await statusOf(replaced), await statusOf(waiting)]).toEqual(['rejected', 'rejected']);
    expect(await inQueue()).toEqual([]);
    const { results } = await env.DB.prepare(
      "SELECT action, target FROM audit_log WHERE action LIKE 'revision.%' ORDER BY rowid",
    ).all<{ action: string; target: string }>();
    expect(results[0]).toEqual({ action: 'revision.hide', target: waiting });
    expect(
      results
        .slice(1)
        .map((r) => r.target)
        .sort(),
    ).toEqual([replaced, waiting].sort());
  });

  it('keeps the reason and the choices after every problem', async () => {
    const moderator = await signedIn('moderator');
    await edit('One.');
    const second = await edit('Two.');
    const third = await edit('Three.');
    await edit('Four.');
    const html = await open(pathOf(second), moderator);
    const form = formIn(html).filter(([name, value]) => name !== 'version' || value !== third);
    const withReason = (fields: [string, string][], reason = 'My own reason') =>
      [...fields, ['reason', reason]] as [string, string][];
    const check = async (fields: [string, string][], status: number, visitor = moderator) => {
      const response = await sendForm(pathOf(second), visitor, fields);
      expect(response.status).toBe(status);
      const answer = await response.text();
      expect(answer).toContain('My own reason');
      return answer;
    };
    const badCsrf = form.map(([n, v]): [string, string] => [n, n === 'csrf' ? 'old' : v]);
    expect(ticked(await check(withReason(badCsrf), 403))).toEqual([second]);
    const none = form.filter(([name]) => name !== 'version');
    expect(await check(withReason(none), 422)).toContain('Choose at least one version to hide.');

    // Someone else publishes. The new version in the list is checked, the other one stays unchecked.
    await edit('Five.');
    const conflict = await check(withReason(form), 409);
    expect(ticked(conflict)).toHaveLength(2);
    expect(ticked(conflict)).not.toContain(third);

    const signedOut = await sendForm(pathOf(second), null, withReason(form));
    expect(signedOut.status).toBe(401);
    expect(await signedOut.text()).toContain('My own reason');
    await check(withReason(form), 403, await signedIn('trusted'));
    expect(await isHidden(second)).toBe(false);

    const noReason = await sendForm(pathOf(second), moderator, withReason(formIn(conflict), ' '));
    expect(noReason.status).toBe(422);
    expect(ticked(await noReason.text())).not.toContain(third);
    expect((await sendForm(pathOf(second), moderator, withReason(formIn(conflict)))).status).toBe(
      200,
    );
    await check(withReason(formIn(conflict)), 409);
    expect(await isHidden(third)).toBe(false);
  });

  it('doesn’t undo the decision of an admin who showed a version again', async () => {
    const moderator = await signedIn('moderator');
    const other = await signedIn('moderator', { id: 'u-other' });
    const boss = await signedIn('admin');
    await edit('One.');
    const second = await edit('Two.');
    await edit('Three.');
    const html = await open(pathOf(second), moderator);
    await hideAll(other, second);
    const shown = formIn(await open(pathOf(second), boss), 'show');
    await sendForm(pathOf(second), boss, [...shown, ['reason', 'It was public']]);
    expect(await isHidden(second)).toBe(false);
    const late = await sendForm(pathOf(second), moderator, [
      ...formIn(html),
      ['reason', 'My own reason'],
    ]);
    expect(late.status).toBe(409);
    const answer = await late.text();
    expect(answer).toContain('My own reason');
    expect(answer).toContain('It was public');
    expect(await isHidden(second)).toBe(false);
  });

  it('keeps the reason if someone else hid everything and the form has another problem', async () => {
    const moderator = await signedIn('moderator');
    const other = await signedIn('moderator', { id: 'u-other' });
    await edit('One.');
    const second = await edit('Two.');
    await edit('Three.');
    const form = formIn(await open(pathOf(second), moderator));
    await hideAll(other, second);
    const noBoxes = form.filter(([name]) => name !== 'version');
    const badCsrf = form.map(([n, v]): [string, string] => [n, n === 'csrf' ? 'old' : v]);
    for (const fields of [noBoxes, badCsrf]) {
      const response = await sendForm(pathOf(second), moderator, [
        ...fields,
        ['reason', 'My own reason'],
      ]);
      expect(response.status).toBe(409);
      expect(await response.text()).toContain('My own reason');
    }
  });

  it('says that something changed before it says what else is wrong', async () => {
    const moderator = await signedIn('moderator');
    await edit('One.');
    const second = await edit('Two.');
    await edit('Three.');
    const old = formIn(await open(pathOf(second), moderator));
    await edit('Four.');
    const response = await sendForm(pathOf(second), moderator, [...old, ['reason', '']]);
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('changed while you had the form open');
  });

  it('works for a page with hundreds of versions', async () => {
    const moderator = await signedIn('moderator');
    await env.DB.prepare(
      `INSERT INTO revisions (id, page_slug, parent_revision_id, author_id, source, summary, status, created_at, published_at)
       SELECT 'v' || value, ?1, IIF(value = 1, NULL, 'v' || (value - 1)), 'system', ?2 || value, '',
         'published', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
       FROM (WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < 600) SELECT value FROM n)`,
    )
      .bind(SLUG, topic('Version '))
      .run();
    await env.DB.prepare(
      `INSERT INTO pages (slug, title, type, current_revision_id, created_at, updated_at)
       VALUES (?, 'Elm Park', 'topic', 'v600', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
      .bind(SLUG)
      .run();
    const result = await hideAll(moderator, 'v1');
    expect(result.offered).toHaveLength(599);
    expect(result.status).toBe(200);
    const row = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM revisions WHERE hidden = 1',
    ).first();
    expect(row).toEqual({ n: 599 });
  });
});

describe('showing a version again', () => {
  async function prepare() {
    const moderator = await signedIn('moderator');
    const boss = await signedIn('admin');
    await edit('One.');
    const second = await edit(`${SECRET}.`, { summary: SECRET });
    await edit('Three.');
    await hideAll(moderator, second);
    return { moderator, boss, second };
  }

  it('is for admins, with a reason, and brings the summary back', async () => {
    const { moderator, boss, second } = await prepare();
    const html = await open(pathOf(second), boss);
    const form: [string, string][] = [...formIn(html, 'show'), ['reason', 'It was public']];
    const asModerator = form.map(([n, v]): [string, string] => [
      n,
      n === 'csrf' ? moderator.csrf : v,
    ]);
    expect((await sendForm(pathOf(second), moderator, asModerator)).status).toBe(403);
    expect(await isHidden(second)).toBe(true);
    const empty = await sendForm(pathOf(second), boss, [...formIn(html, 'show'), ['reason', '']]);
    expect(empty.status).toBe(422);

    expect((await sendForm(pathOf(second), boss, form)).status).toBe(303);
    expect(await isHidden(second)).toBe(false);
    expect(await open(`/edit/${SLUG}/revisions/${second}`, null)).toContain(SECRET);
    expect(await stored('html/recent.html')).toContain(SECRET);
    const after = await open(pathOf(second), moderator);
    expect(after).toContain('showed this version again');
    expect(after).toContain('It was public');

    const again = await sendForm(pathOf(second), boss, form);
    expect(again.status).toBe(409);
    expect(await again.text()).toContain('It was public');
  });

  it('doesn’t undo a hiding that the admin never saw', async () => {
    const { moderator, boss, second } = await prepare();
    const html = await open(pathOf(second), boss);
    const form: [string, string][] = [...formIn(html, 'show'), ['reason', 'It was public']];
    await sendForm(pathOf(second), boss, form);
    await hideAll(moderator, second, 'Another reason');
    const late = await sendForm(pathOf(second), boss, form);
    expect(late.status).toBe(409);
    expect(await late.text()).toContain('It was public');
    expect(await isHidden(second)).toBe(true);

    // Another problem in the same form doesn't swap in the newer state.
    const long = 'x'.repeat(501);
    for (const change of [
      ['reason', long],
      ['csrf', 'old'],
    ]) {
      const fields = form.map(([n, v]): [string, string] => [n, n === change[0] ? change[1]! : v]);
      const response = await sendForm(pathOf(second), boss, fields);
      expect(response.status, change[0]).toBe(409);
      expect(await response.text()).toContain('Someone else changed this version');
    }
  });

  it('keeps the reason of a show form with another problem if the version is visible by now', async () => {
    const { boss, second } = await prepare();
    const form = formIn(await open(pathOf(second), boss), 'show');
    await sendForm(pathOf(second), boss, [...form, ['reason', 'First']]);
    const late = await sendForm(
      pathOf(second),
      boss,
      form
        .map(([n, v]): [string, string] => [n, n === 'csrf' ? 'old' : v])
        .concat([['reason', 'My own reason']]),
    );
    expect(late.status).toBe(409);
    expect(await late.text()).toContain('My own reason');
  });

  it('says so if the home page follows later, and links the version that was hidden', async () => {
    const moderator = await signedIn('moderator');
    const boss = await signedIn('admin');
    await edit('One.');
    const second = await edit('Two.');
    const third = await edit('Three.');
    await edit('Four.');
    const form = formIn(await open(pathOf(second), moderator));
    const answer = await sendForm(pathOf(second), moderator, [
      ...form.filter(([name, value]) => name !== 'version' || value === third),
      ['reason', 'x'],
    ]);
    expect(await answer.text()).toContain(`href="${pathOf(third)}"`);

    const shown = formIn(await open(pathOf(third), boss), 'show');
    vi.spyOn(R2HtmlStore.prototype, 'put').mockRejectedValue(new Error('down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const late = await sendForm(pathOf(third), boss, [...shown, ['reason', 'x']]);
    expect(late.status).toBe(200);
    expect(await late.text()).toContain('usually within an hour');
  });
});

describe('reading a hidden text', () => {
  const readings = async () =>
    (
      await env.DB.prepare(
        "SELECT actor_id, target, detail FROM audit_log WHERE action = 'revision.read'",
      ).all()
    ).results;

  async function prepare() {
    const moderator = await signedIn('moderator');
    const boss = await signedIn('admin', { name: 'Dana' });
    await edit('One.');
    const second = await edit(`${SECRET}.`, { summary: SECRET });
    await edit('Three.');
    await hideAll(moderator, second);
    return { moderator, boss, second };
  }

  it('is written down each time, without the text, and opening the page is not', async () => {
    const { moderator, boss, second } = await prepare();
    const html = await open(pathOf(second), boss);
    await open(pathOf(second), boss);
    expect(await readings()).toEqual([]);
    for (let i = 0; i < 2; i++)
      expect(await (await sendForm(pathOf(second), boss, formIn(html, 'read'))).text()).toContain(
        SECRET,
      );
    const row = { actor_id: boss.id, target: second, detail: null };
    expect(await readings()).toEqual([row, row]);
    expect(await open(pathOf(second), moderator)).toContain('Dana read the hidden text.');
    // It's no change, so a form for showing the version is still good.
    const show: [string, string][] = [...formIn(html, 'show'), ['reason', 'It was public']];
    expect((await sendForm(pathOf(second), boss, show)).status).toBe(303);
  });

  it('shows nothing without the row in the log', async () => {
    const { boss, second } = await prepare();
    await signedIn('admin', { id: 'u-stays' });
    const form = formIn(await open(pathOf(second), boss), 'read');
    const check = async (fields: [string, string][], status: number) => {
      const response = await sendForm(pathOf(second), boss, fields);
      expect(response.status).toBe(status);
      expect(await response.text()).not.toContain(SECRET);
      expect(await readings()).toEqual([]);
    };
    await check(
      form.map(([n, v]) => [n, n === 'csrf' ? 'old' : v]),
      403,
    );
    during(D1HiddenVersions.prototype, 'versionsOf', () =>
      env.DB.prepare("UPDATE users SET trust_level = 'moderator' WHERE id = ?").bind(boss.id).run(),
    );
    await check(form, 403);
    await env.DB.prepare("UPDATE users SET trust_level = 'admin' WHERE id = ?").bind(boss.id).run();
    // Someone shows it again in between, so there's no hidden text to read.
    during(D1HiddenVersions.prototype, 'versionsOf', () => env.DB.batch(showBySql(second)));
    await check(form, 303);
    // Someone hides it in between, and the form comes from another site.
    during(D1HiddenVersions.prototype, 'versionsOf', () => hideAll(boss, second));
    expect((await sendForm(pathOf(second), boss, [['action', 'read']])).status).toBe(403);
    expect(await isHidden(second)).toBe(true);
    expect(await readings()).toEqual([]);
  });
});

describe('hiding at the same moment as something else', () => {
  async function prepare() {
    const moderator = await signedIn('moderator');
    await signedIn('new', { id: 'u-kim' });
    await edit('One.');
    const second = await edit(`${SECRET}.`);
    const third = await edit('Three.');
    const waiting = await edit('Mine.', { by: 'u-kim' });
    return { moderator, second, third, waiting };
  }

  /** Hides everything that the form of `id` offers, and runs `between` right before the transaction. */
  async function hideDuring(visitor: Visitor, id: string, between: () => Promise<unknown>) {
    const html = await open(pathOf(id), visitor);
    during(D1HiddenVersions.prototype, 'versionsOf', between);
    const form: [string, string][] = [...formIn(html), ['reason', 'My own reason']];
    const response = await sendForm(pathOf(id), visitor, form);
    return { status: response.status, html: await response.text() };
  }

  it('hides nothing if someone publishes', async () => {
    const { moderator, second, third } = await prepare();
    const { status, html } = await hideDuring(moderator, second, () => edit('Four.'));
    expect(status).toBe(409);
    expect(html).toContain('My own reason');
    expect(ticked(html)).toContain(third);
    expect(await isHidden(second)).toBe(false);
  });

  it('hides nothing if someone restores the version', async () => {
    const { moderator, second, third } = await prepare();
    const visitor = await signedIn('trusted');
    const path = `/edit/${SLUG}/revisions/${second}/restore`;
    const { status } = await hideDuring(moderator, second, async () => {
      const restored = await postForm(path, { base_revision_id: third }, { visitor });
      expect(restored.status).toBe(303);
    });
    expect(status).toBe(409);
    expect(await isHidden(second)).toBe(false);
  });

  it('hides nothing if a reviewer approves the edit, and gives the reason back', async () => {
    const { moderator, waiting } = await prepare();
    const { status, html } = await hideDuring(moderator, waiting, async () => {
      expect((await approveRevision(deps(), waiting, { id: 'system' })).ok).toBe(true);
    });
    expect(status).toBe(409);
    expect(html).toContain('This is the current version now');
    expect(html).toContain('My own reason');
    expect(await isHidden(waiting)).toBe(false);
  });

  it('hides nothing if the author replaces the edit', async () => {
    const { moderator, waiting } = await prepare();
    let newer = '';
    const { status, html } = await hideDuring(moderator, waiting, async () => {
      newer = await edit('Mine again.', { by: 'u-kim' });
    });
    expect(status).toBe(409);
    expect(ticked(html)).toEqual([waiting, newer]);
    expect(await inQueue()).toEqual([newer]);
  });

  it('lets one of two moderators do it, and tells the other one', async () => {
    const { moderator, second } = await prepare();
    const other = await signedIn('moderator', { id: 'u-other' });
    const { status, html } = await hideDuring(moderator, second, () => hideAll(other, second));
    expect(status).toBe(409);
    expect(html).toContain('This version is already hidden');
    expect(html).toContain('My own reason');
    const { results } = await env.DB.prepare(
      "SELECT actor_id FROM audit_log WHERE action = 'revision.hide'",
    ).all();
    expect(results).toEqual([{ actor_id: 'u-other' }]);
  });

  it('hides nothing for someone who just lost the role', async () => {
    const { moderator, second } = await prepare();
    const { status, html } = await hideDuring(moderator, second, () =>
      env.DB.prepare("UPDATE users SET trust_level = 'trusted' WHERE id = ?")
        .bind(moderator.id)
        .run(),
    );
    expect(status).toBe(403);
    expect(html).toContain('My own reason');
    expect(await isHidden(second)).toBe(false);
  });

  it('refuses a restore that read the text before', async () => {
    const { moderator, second, third } = await prepare();
    for (const level of ['trusted', 'new'] as const) {
      const visitor = await signedIn(level);
      if (await isHidden(second)) await env.DB.batch(showBySql(second));
      // The restore has read the text by the time it looks up the account.
      during(D1AccountRepository.prototype, 'standing', () => hideAll(moderator, second));
      const response = await postForm(
        `/edit/${SLUG}/revisions/${second}/restore`,
        { base_revision_id: third },
        { visitor },
      );
      expect(response.status, level).toBe(409);
      expect(await response.text()).toContain('A moderator hid this version');
      expect(await isHidden(second)).toBe(true);
      expect((await repo().getPage(SLUG))?.currentRevisionId).toBe(third);
    }
  });

  it('compares nothing in the editor if the version is hidden during the request', async () => {
    const { moderator, second } = await prepare();
    const visitor = await signedIn('trusted');
    // The request has read the version that the form started from.
    during(D1AccountRepository.prototype, 'standing', () => hideAll(moderator, second));
    const form = { title: 'Elm Park', type: 'topic', body: 'My own words.', action: 'publish' };
    const response = await postForm(
      `/edit/${SLUG}`,
      { ...form, base_revision_id: second },
      { visitor },
    );
    expect(response.status).toBe(409);
    const html = await response.text();
    expect(html).toContain('A moderator hid the version that you started from');
    expect(html).toContain('My own words.');
    expect(html).not.toContain(SECRET);
  });

  it('refuses an approval that read the edit before', async () => {
    const { moderator, third, waiting } = await prepare();
    const request = deps();
    during(D1PageRepository.prototype, 'getRevision', () => hideAll(moderator, waiting));
    const result = await approveRevision(request, waiting, { id: 'system' });
    expect(result.ok).toBe(false);
    expect(await isHidden(waiting)).toBe(true);
    expect((await repo().getPage(SLUG))?.currentRevisionId).toBe(third);
  });

  it('reads the page again if its version is replaced and hidden in between', async () => {
    const { moderator, third } = await prepare();
    during(D1PageRepository.prototype, 'getPage', async () => {
      await edit('Four.');
      await hideAll(moderator, third);
    });
    const response = await get(`/api/pages/${SLUG}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ source: topic('Four.'), valid: true });
  });
});

/** An admin shows a version again without the site. */
const showBySql = (id: string) => [
  env.DB.prepare(
    "INSERT INTO audit_log (id, action, target, created_at, actor_id) VALUES (?, 'revision.show', ?, '2026-06-03T00:00:00.000Z', 'system')",
  ).bind(crypto.randomUUID(), id),
  env.DB.prepare('UPDATE revisions SET hidden = 0 WHERE id = ?').bind(id),
];

describe('the database', () => {
  const log = (id: string, action: string, actor: string) =>
    env.DB.prepare(
      "INSERT INTO audit_log (id, action, target, created_at, actor_id) VALUES (?, ?, ?, 'a', ?)",
    ).bind(crypto.randomUUID(), action, id, actor);
  const mark = (id: string, value = 1) =>
    env.DB.prepare('UPDATE revisions SET hidden = ? WHERE id = ?').bind(value, id);

  it('changes the mark only after a moderator said so in the log', async () => {
    await signedIn('trusted');
    await signedIn('moderator');
    await edit('One.');
    const second = await edit('Two.');
    await edit('Three.');
    const refused = /only a moderator can hide a version or show it again/;
    await expect(mark(second).run()).rejects.toThrow(refused);
    await expect(
      env.DB.batch([log(second, 'revision.hide', 'u-trusted'), mark(second)]),
    ).rejects.toThrow(refused);
    await expect(
      env.DB.batch([log(second, 'revision.show', 'u-moderator'), mark(second)]),
    ).rejects.toThrow(refused);
    await env.DB.batch([log(second, 'revision.hide', 'u-moderator'), mark(second)]);
    await expect(mark(second, 0).run()).rejects.toThrow(refused);
    await env.DB.batch(showBySql(second));
    expect(await isHidden(second)).toBe(false);
  });

  it('refuses to hide the current version, and to publish a hidden one', async () => {
    await edit('One.');
    const second = await edit('Two.');
    const third = await edit('Three.');
    await expect(
      env.DB.batch([log(third, 'revision.hide', 'system'), mark(third)]),
    ).rejects.toThrow(/current version of a page cannot be hidden/);
    await env.DB.batch([log(second, 'revision.hide', 'system'), mark(second)]);
    await expect(
      env.DB.prepare('UPDATE pages SET current_revision_id = ? WHERE slug = ?')
        .bind(second, SLUG)
        .run(),
    ).rejects.toThrow(/a hidden version cannot be published/);
    await expect(
      env.DB.prepare(
        `INSERT INTO pages (slug, title, type, current_revision_id, created_at, updated_at)
         VALUES ('other', 'Other', 'topic', ?, 'a', 'a')`,
      )
        .bind(second)
        .run(),
    ).rejects.toThrow(/a hidden version cannot be published/);
  });

  it('never has a hidden edit that waits, or a new version that is hidden', async () => {
    await signedIn('new', { id: 'u-kim' });
    await edit('One.');
    const waiting = await edit('Mine.', { by: 'u-kim' });
    await expect(
      env.DB.batch([log(waiting, 'revision.hide', 'system'), mark(waiting)]),
    ).rejects.toThrow(/a hidden version cannot wait for review/);
    await expect(
      env.DB.prepare(
        `INSERT INTO revisions (id, page_slug, parent_revision_id, author_id, source, summary, status, created_at, hidden)
         VALUES ('h', ?, NULL, 'system', 'x', '', 'rejected', 'a', 1)`,
      )
        .bind(SLUG)
        .run(),
    ).rejects.toThrow(/a new version is never hidden/);
  });

  it('raises the site version only for what stored pages show', async () => {
    const version = () => repo().siteVersion();
    await signedIn('new', { id: 'u-kim' });
    const moderator = await signedIn('moderator');
    await edit('One.');
    const second = await edit('Two.');
    await edit('Three.');
    const waiting = await edit('Mine.', { by: 'u-kim' });
    const before = await version();
    await hideAll(moderator, waiting);
    expect(await version()).toBe(before);
    expect(await waitingKeys()).toEqual([]);
    await hideAll(moderator, second);
    expect(await version()).toBeGreaterThan(before);
  });

  it('reads only the versions and the log of one page', async () => {
    const moderator = await signedIn('moderator');
    await edit('One.');
    const second = await edit('Two.');
    await edit('Three.');
    const prepare = vi.spyOn(env.DB, 'prepare');
    await hideAll(moderator, second);
    const queries = prepare.mock.calls
      .map(([sql]) => sql)
      .filter((sql) => /revisions|audit_log/.test(sql));
    prepare.mockRestore();
    expect(queries.some((sql) => sql.startsWith('UPDATE revisions SET hidden'))).toBe(true);
    for (const sql of queries) {
      const numbers = [...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]));
      const count = Math.max(sql.match(/\?(?!\d)/g)?.length ?? 0, ...numbers);
      const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...Array.from({ length: count }, () => null))
        .all<{ detail: string }>();
      const scans = results.filter((r) =>
        /^SCAN (r|l|u|newest|newer|revisions|audit_log)\b/.test(r.detail),
      );
      expect(scans, sql).toEqual([]);
    }
  });

  it('keeps the text, and keeps everything as it was after a refusal', async () => {
    const moderator = await signedIn('moderator');
    await edit('One.');
    const second = await edit(`${SECRET}.`, { summary: 'Mine' });
    await edit('Three.');
    const before = await everything();
    const seen = await hidden().versionsOf(SLUG);
    const by = { actorId: moderator.id, reason: 'x', region: null, now: new Date() };
    const renders = { targets: [], heldUntil: 0 };
    const old = { ...seen, state: '{}' };
    expect(await hidden().hide(old, [second], by, renders)).toEqual({ status: 'conflict' });
    expect(await everything()).toBe(before);
    const other = await edit('Else.', { slug: 'other-page' });
    await edit('Else, again.', { slug: 'other-page' });
    const beforeOther = await everything();
    for (const ids of [[], [second, other], [other], [second, 'x']])
      expect(await hidden().hide(seen, ids, by, renders), ids.join()).toEqual({
        status: 'conflict',
      });
    expect(await everything()).toBe(beforeOther);
    const nobody = { ...by, actorId: 'u-nobody' };
    expect(await hidden().hide(seen, [second], nobody, renders)).toEqual({ status: 'refused' });
    expect(await everything()).toBe(beforeOther);
    const reader = { actorId: (await signedIn('admin')).id, region: null, now: new Date() };
    expect(await hidden().read(second, reader)).toEqual({ status: 'conflict' });
    await hideAll(moderator, second);
    expect(await hidden().read(second, by)).toEqual({ status: 'refused' });
    expect(await hidden().read(second, reader)).toEqual({
      status: 'read',
      text: { source: topic(`${SECRET}.`), summary: 'Mine' },
    });
  });
});
