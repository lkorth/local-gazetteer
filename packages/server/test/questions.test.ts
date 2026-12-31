import type { Question, QuestionStep } from '@local-gazetteer/core';
import { RATE_LIMITS, findEntry, questionPath } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublishDeps, RevisionInput } from '../src/index.js';
import {
  D1PageProtection,
  D1QuestionRepository,
  D1VocabularyRepository,
  approveRevision,
  askQuestion,
  changeQuestion,
  rebuildAll,
  renderQueued,
  retireEntry,
  submitRevision,
} from '../src/index.js';
import { cacheKeyFor } from '../src/serve.js';
import { ORIGIN, admin, makeDeps, pauseBefore, revision, source, waitingKeys } from './helpers.js';
import type { RequestOptions, Visitor } from './http.js';
import { get, postForm, signedIn } from './http.js';

// Questions on pages (decision 0027).

afterEach(() => vi.restoreAllMocks());

const questions = () => new D1QuestionRepository(env.DB);
const deps = (overrides: Partial<PublishDeps> = {}) =>
  makeDeps({ newId: () => crypto.randomUUID(), now: () => new Date(), ...overrides });

const PARK = { title: 'Elm Park', type: 'place', place_type: 'park', area: 'old-town' };
const PARK_TEXT = 'A park.\n\n## The pond\n\nDucks.\n';

/** Publishes a page and returns the id of the revision. */
async function publish(
  slug = 'elm-park',
  body = PARK_TEXT,
  options: Partial<RevisionInput> & { fields?: Record<string, string>; deps?: PublishDeps } = {},
): Promise<string> {
  const { fields = PARK, deps: use = deps(), ...input } = options;
  const result = await submitRevision(use, revision(slug, source(fields, body), input));
  if (!result.ok) throw new Error(result.errors.join('; '));
  return result.revisionId;
}

const FORM = { page: 'elm-park', text: 'Who dug the pond?', type: 'missing', section: '' };

const send = (
  visitor: Visitor | null,
  fields: Partial<typeof FORM> & { csrf?: string } = {},
  options: RequestOptions = {},
) => postForm('/account/questions/new', { ...FORM, ...fields }, { visitor, ...options });

/** Asks a question that the site has to take. */
async function ask(visitor: Visitor, fields: Partial<typeof FORM> = {}): Promise<Question> {
  const response = await send(visitor, fields);
  expect(response.status).toBe(303);
  const id = /^\/account\/questions\/([0-9a-f]{32})$/.exec(
    response.headers.get('location') ?? '',
  )?.[1];
  return stored(id ?? '');
}

async function stored(id: string): Promise<Question> {
  const question = await questions().find(id);
  if (!question) throw new Error(`There is no question ${id}`);
  return question;
}

const statusOf = async ({ id }: Question) => (await stored(id)).status;

const decide = (
  question: Question,
  action: string,
  visitor: Visitor | null,
  { reason = 'Private details', version = question.version } = {},
) =>
  postForm(
    `/admin/questions/${question.id}`,
    { action, reason, version: String(version) },
    { visitor },
  );

const withdraw = (question: Question, visitor: Visitor | null) =>
  postForm(`/account/questions/${question.id}/withdraw`, {}, { visitor });

const count = async (table: string) =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>('n')) ?? 0;

const html = async (path: string, options: RequestOptions = {}) =>
  (await get(path, options)).text();

/** Every address where a reader could see a question of Elm Park. */
const PUBLIC_PATHS = [
  '/',
  '/elm-park',
  '/recent',
  '/areas/old-town',
  '/types/park',
  '/questions',
  '/questions?type=missing',
  '/questions?area=old-town',
  '/questions?about=elm-park',
  '/search?q=pond',
  '/search?q=dug',
  '/edit/elm-park/history',
];

/** The addresses, stored files and cached answers that hold the text of the question. */
async function seenAt(text: string, id: string): Promise<string[]> {
  const found: string[] = [];
  for (const path of [...PUBLIC_PATHS, questionPath(id)])
    if ((await html(path)).includes(text)) found.push(path);
  const { objects } = await env.CONTENT.list();
  for (const { key } of objects) {
    const file = await env.CONTENT.get(key);
    if (file && (await file.text()).includes(text)) found.push(key);
  }
  for (const path of PUBLIC_PATHS) {
    const copy = await caches.default.match(cacheKeyFor(ORIGIN, path));
    if (copy && (await copy.text()).includes(text)) found.push(`the edge: ${path}`);
  }
  return found;
}

/** Where everyone sees an open question. */
const EVERYWHERE = [
  '/elm-park',
  '/questions',
  '/questions?type=missing',
  '/questions?area=old-town',
  '/questions?about=elm-park',
];

describe('asking a question', () => {
  it('puts the question of a trusted account on the page and the lists at once', async () => {
    await publish();
    const visitor = await signedIn('trusted', { name: 'Dot' });
    const question = await ask(visitor, { section: 'The pond', type: 'missing' });
    expect(question).toMatchObject({
      pageSlug: 'elm-park',
      pageTitle: 'Elm Park',
      authorName: 'Dot',
      text: FORM.text,
      type: 'missing',
      section: 'The pond',
      status: 'open',
      closedAs: null,
    });
    const seen = await seenAt(FORM.text, question.id);
    expect(seen).toEqual(expect.arrayContaining([...EVERYWHERE, questionPath(question.id)]));
    // Only these. The search finds pages, not questions.
    expect(seen.filter((where) => /search|recent|types|history/.test(where))).toEqual([]);
    expect(await html(`/account/questions/${question.id}`, { visitor })).toContain(
      'Everyone can see your question',
    );
    expect(await waitingKeys()).toEqual([]);
  });

  it('lets the question of a new account wait, and only its author and reviewers see it', async () => {
    await publish();
    const author = await signedIn('new');
    const question = await ask(author);
    expect(question).toMatchObject({ status: 'waiting', publishedAt: null });
    expect(await seenAt(FORM.text, question.id)).toEqual([]);

    const reviewer = await signedIn('trusted');
    const other = await signedIn('new', { id: 'u-other' });
    for (const [path, visitor, status] of [
      [`/account/questions/${question.id}`, author, 200],
      [`/account/questions/${question.id}`, other, 404],
      [`/account/questions/${question.id}`, reviewer, 404],
      [`/account/questions/${question.id}`, null, 303],
      [`/admin/questions/${question.id}`, reviewer, 200],
      [`/admin/questions/${question.id}`, author, 403],
      [`/admin/questions/${question.id}`, null, 303],
      ['/admin/questions', reviewer, 403],
    ] as const) {
      const response = await get(path, { visitor });
      expect(response.status, `${path} for ${visitor?.id}`).toBe(status);
      expect(response.headers.get('cache-control'), path).toBe('no-store');
    }
    // The public address answers its author too as if there was no question.
    const unknown = 'f'.repeat(32);
    const response = await get(questionPath(question.id), { visitor: author });
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await response.text()).replaceAll(question.id, unknown)).toBe(
      await html(questionPath(unknown)),
    );
    expect(await html('/admin/review', { visitor: reviewer })).toContain(FORM.text);
  });

  it('keeps the text of a question exactly, and never reads it as Markdown or HTML', async () => {
    await publish();
    const text = '<script>alert(1)</script> [[Elm Park]] **x** https://a.example';
    const question = await ask(await signedIn(), { text });
    expect(question.text).toBe(text);
    const escaped = '&lt;script&gt;alert(1)&lt;/script&gt; [[Elm Park]] **x** https://a.example';
    for (const path of [...EVERYWHERE, questionPath(question.id)]) {
      const page = await html(path);
      expect(page, path).toContain(escaped);
      expect(page, path).not.toContain('<script>alert');
      expect(page, path).not.toContain('href="https://a.example');
    }
  });

  it('is about any page that readers can open, also the description of an area', async () => {
    const fields = { title: 'Old Town', type: 'description' };
    await publish('areas/old-town', 'The oldest part.', { fields });
    const visitor = await signedIn();
    const question = await ask(visitor, { page: 'areas/old-town' });
    expect(await html('/areas/old-town')).toContain(FORM.text);
    expect(await html('/questions?area=old-town')).toContain(FORM.text);
    expect(await html(questionPath(question.id))).toContain('href="/areas/old-town"');
  });

  it('needs a page', async () => {
    const visitor = await signedIn();
    for (const page of ['nowhere', '../x', '']) {
      const response = await get(`/account/questions/new?page=${encodeURIComponent(page)}`, {
        visitor,
      });
      expect(response.status, page).toBe(404);
      expect((await send(visitor, { page })).status, page).toBe(404);
    }
    expect(await count('questions')).toBe(0);
  });

  it('gives the text back after every problem', async () => {
    await publish();
    const visitor = await signedIn();
    const fields = { text: 'Who <dug> it?', section: 'The pond' };
    for (const [status, response] of [
      [401, send(null, fields)],
      [403, send(visitor, { ...fields, csrf: 'old' })],
      [422, send(visitor, { ...fields, type: '' })],
      [422, send(visitor, { ...fields, section: 'Gone' })],
    ] as const) {
      const answer = await response;
      expect(answer.status).toBe(status);
      expect(answer.headers.get('cache-control')).toBe('no-store');
      expect(await answer.text()).toContain('Who &lt;dug&gt; it?</textarea>');
    }
    expect(await count('questions')).toBe(0);
  });

  it('does not happen for a form from another site', async () => {
    await publish();
    const response = await send(await signedIn(), {}, { originHeader: 'https://evil.example' });
    expect(response.status).toBe(403);
    expect(await count('questions')).toBe(0);
  });

  it('is refused for an account that was suspended or lost its role during the request', async () => {
    await publish();
    const details = { text: FORM.text, type: 'missing', section: null } as const;
    const standing = { publishedEditCount: 0, status: 'active' } as const;
    const gone = await signedIn('trusted', { id: 'u-gone', status: 'suspended' });
    // The request read the account before that.
    const before = { ...standing, id: gone.id, trustLevel: 'trusted' } as const;
    expect(await askQuestion(deps(), 'elm-park', details, before)).toEqual({ status: 'refused' });
    const sam = await signedIn('new', { id: 'u-sam' });
    const asked = await askQuestion(deps(), 'elm-park', details, { ...before, id: sam.id });
    expect(asked).toMatchObject({ status: 'stored', isOpen: false });
    expect(await count('questions')).toBe(1);
  });

  it('leads someone who has to sign in back to the form', async () => {
    await publish();
    const response = await get('/account/questions/new?page=elm-park');
    expect(response.headers.get('location')).toBe(
      `/login?next=${encodeURIComponent('/account/questions/new?page=elm-park')}`,
    );
  });

  it('stores a form that comes twice only once, also at the same moment', async () => {
    await publish();
    const visitor = await signedIn();
    const responses = await Promise.all([send(visitor), send(visitor), send(visitor)]);
    const locations = responses.map((r) => r.headers.get('location'));
    expect(new Set(locations).size).toBe(1);
    expect(locations[0]).toMatch(/^\/account\/questions\/[0-9a-f]{32}$/);
    expect(await count('questions')).toBe(1);
    // A repeat uses no slot of the limit.
    expect(
      await env.DB.prepare("SELECT count FROM rate_limits WHERE key LIKE 'question:%'").first(
        'count',
      ),
    ).toBe(1);
    // Nothing waits for a render that nobody does.
    await send(visitor);
    expect(await waitingKeys()).toEqual([]);
    // Another person can ask the same.
    await ask(await signedIn('trusted', { id: 'u-other' }));
    expect(await count('questions')).toBe(2);
  });

  it('checks the account and the page also for a question that comes twice', async () => {
    await publish();
    const details = { text: FORM.text, type: 'missing', section: null } as const;
    const author = await signedIn();
    const before = {
      id: author.id,
      trustLevel: 'trusted',
      publishedEditCount: 0,
      status: 'active',
    } as const;
    const first = await askQuestion(deps(), 'elm-park', details, before);
    expect(await askQuestion(deps(), 'elm-park', details, before)).toEqual({
      status: 'repeated',
      id: first.status === 'stored' ? first.id : '',
    });
    await env.DB.prepare("UPDATE users SET status = 'suspended' WHERE id = ?")
      .bind(author.id)
      .run();
    expect(await askQuestion(deps(), 'elm-park', details, before)).toEqual({ status: 'refused' });

    await publish('areas/old-town', 'Old houses.', {
      fields: { title: 'Old Town', type: 'description' },
    });
    const asker = { ...before, id: admin.id };
    await askQuestion(deps(), 'areas/old-town', details, asker);
    await retire('areas/old-town', null);
    expect(await askQuestion(deps(), 'areas/old-town', details, asker)).toEqual({
      status: 'no-page',
    });
    expect(await waitingKeys()).toEqual([]);
  });

  it('has a limit for each account and day', async () => {
    await publish();
    const visitor = await signedIn('new');
    const { requests } = RATE_LIMITS.questionNew;
    await ask(visitor);
    await env.DB.prepare('UPDATE rate_limits SET count = ?')
      .bind(requests - 2)
      .run();
    const responses = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => send(visitor, { text: `Question ${n}?` })),
    );
    expect(responses.map((r) => r.status).sort()).toEqual([303, 303, 429, 429, 429]);
    const refused = responses.find((r) => r.status === 429);
    expect(Number(refused?.headers.get('retry-after'))).toBeGreaterThan(0);
    const page = await refused?.text();
    expect(page).toContain(`You’ve reached your limit of ${requests} questions a day.`);
    expect(page).toMatch(/Question \d\?<\/textarea>/);
  });
});

describe('the list of questions', () => {
  it('has the open ones, newest first, a part at a time and by type and area', async () => {
    await publish();
    await publish('diner', 'Eggs.', { fields: { ...PARK, title: 'Diner', area: 'riverside' } });
    const visitor = await signedIn('admin');
    const author = { id: visitor.id, trustLevel: 'admin', publishedEditCount: 0 } as const;
    for (let n = 1; n <= 32; n++) {
      const result = await askQuestion(
        deps(),
        n % 2 ? 'elm-park' : 'diner',
        { text: `Question ${n}?`, type: n % 4 ? 'missing' : 'source', section: null },
        { ...author, status: 'active' },
        { render: false, createdAt: new Date(Date.UTC(2026, 0, n)) },
      );
      expect(result.status).toBe('stored');
    }
    const numbers = async (path: string) =>
      [...(await html(path)).matchAll(/>Question (\d+)\?</g)].map(([, n]) => Number(n));
    const first = await numbers('/questions');
    expect(first).toEqual(Array.from({ length: 30 }, (_, i) => 32 - i));
    expect(await numbers('/questions?page=2')).toEqual([2, 1]);
    expect(await numbers('/questions?page=3')).toEqual([]);
    expect(await numbers('/questions?type=source')).toEqual([32, 28, 24, 20, 16, 12, 8, 4]);
    expect(await numbers('/questions?type=source&area=old-town')).toEqual([]);
    expect(new Set((await numbers('/questions?area=riverside')).map((n) => n % 2))).toEqual(
      new Set([0]),
    );
    // What the site does not know changes nothing.
    expect(await numbers('/questions?type=x&area=atlantis&page=-1')).toEqual(first);
    expect((await get('/questions?about=nowhere')).status).toBe(404);
    await rebuildAll(deps());
    expect(
      [...(await html('/elm-park')).matchAll(/>Question (\d+)\?</g)].map(([, n]) => n),
    ).toEqual(['31', '29', '27']);
    expect(await html('/elm-park')).toContain('All 16 open questions about this page');
  });

  it('keeps the questions of an area that was replaced', async () => {
    await publish();
    await ask(await signedIn());
    await retire('areas/old-town', 'riverside');
    expect(await html('/questions?area=riverside')).toContain(FORM.text);
    expect(await html('/questions?area=old-town')).toContain(FORM.text);
  });

  it('leaves out the questions about a description that nobody can open anymore', async () => {
    await publish('areas/old-town', 'Old.', { fields: { title: 'Old Town', type: 'description' } });
    const visitor = await signedIn();
    const question = await ask(visitor, { page: 'areas/old-town' });
    await retire('areas/old-town', 'riverside');
    expect(await html('/questions')).not.toContain(FORM.text);
    expect((await get(questionPath(question.id))).status).toBe(404);
    expect((await get('/questions?about=areas%2Fold-town')).status).toBe(404);
    expect((await send(visitor, { page: 'areas/old-town', text: 'And now?' })).status).toBe(404);
  });

  it('is kept by the browser only without filters, because the offline copy has one address', async () => {
    const cacheControl = async (path: string) => (await get(path)).headers.get('cache-control');
    for (const from of ['the database', 'the edge']) {
      expect(await cacheControl('/questions'), from).toBe('public, max-age=0, must-revalidate');
      expect(await cacheControl('/questions?type=wrong')).toBe('no-store');
      expect(await cacheControl('/questions?page=2')).toBe('no-store');
    }
  });

  it('comes from the edge until something changes', async () => {
    await publish();
    await html('/questions');
    const load = vi.spyOn(D1QuestionRepository.prototype, 'listOpen');
    await html('/questions');
    expect(load).not.toHaveBeenCalled();
    await ask(await signedIn());
    expect(await html('/questions')).toContain(FORM.text);
  });

  it('is no list for an address that names no page', async () => {
    await publish();
    await ask(await signedIn());
    for (const about of ['nowhere', 'questions', 'Bad!Slug']) {
      const response = await get(`/questions?about=${encodeURIComponent(about)}`);
      expect(response.status, about).toBe(404);
      expect(response.headers.get('cache-control'), about).toBe('no-store');
    }
    expect((await get('/questions?about=')).status).toBe(200);
  });

  it('fills no space at the edge for filters and pages that someone made up', async () => {
    await publish();
    const load = vi.spyOn(D1QuestionRepository.prototype, 'listOpen');
    const loads = async (path: string) => {
      load.mockClear();
      for (let i = 0; i < 2; i++) expect((await get(path)).status).toBe(200);
      return load.mock.calls.length;
    };
    expect(await loads('/questions?area=nowhere')).toBe(2);
    expect(await loads('/questions?page=999')).toBe(2);
    expect(await loads('/questions?area=old-town')).toBe(1);
  });

  it('never depends on who asks', async () => {
    await publish();
    const visitor = await signedIn('admin', { name: 'Dot the admin' });
    const question = await ask(await signedIn('trusted'));
    for (const path of ['/questions', questionPath(question.id)]) {
      const signedOut = await html(path);
      expect(await html(path, { visitor })).toBe(signedOut);
      expect(signedOut).not.toContain('Dot the admin');
    }
  });
});

/** Takes an entry out of use, as the admin page does. */
async function retire(slug: string, replacement: string | null) {
  const vocabulary = new D1VocabularyRepository(env.DB);
  const loaded = await vocabulary.loadForChange();
  const found = findEntry(loaded.vocabulary, slug);
  if (!found) throw new Error(`There is no ${slug}`);
  const version = (await vocabulary.version(found.entry)) ?? '';
  const publishing = deps({ vocabulary: loaded.vocabulary });
  await retireEntry(
    { publish: publishing, vocabulary, version: loaded.version },
    found,
    replacement,
    version,
    { actorId: admin.id, now: new Date(), newId: () => crypto.randomUUID() },
  );
  await renderQueued(publishing);
}

describe('a decision about a question', () => {
  it('publishes a question that waits, from the queue', async () => {
    await publish();
    const question = await ask(await signedIn('new'));
    const reviewer = await signedIn('trusted');
    const response = await decide(question, 'approve', reviewer);
    expect(response.headers.get('location')).toBe('/admin/review');
    expect(await seenAt(FORM.text, question.id)).toEqual(expect.arrayContaining(EVERYWHERE));
    expect(await stored(question.id)).toMatchObject({
      status: 'open',
      publishedAt: expect.any(String),
    });
  });

  it('counts nothing toward the trusted role', async () => {
    await publish();
    const author = await signedIn('new');
    const reviewer = await signedIn('trusted');
    for (let n = 0; n <= testConfig.moderation.editsUntilTrusted; n++)
      await decide(await ask(author, { text: `Question ${n}?` }), 'approve', reviewer);
    expect((await ask(author, { text: 'One more?' })).status).toBe('waiting');
  });

  it('rejects one that readers then never see', async () => {
    await publish();
    const author = await signedIn('new');
    const question = await ask(author);
    await decide(question, 'reject', await signedIn('trusted'));
    expect(await seenAt(FORM.text, question.id)).toEqual([]);
    expect(await html(`/account/questions/${question.id}`, { visitor: author })).toContain(
      'A reviewer decided not to publish your question.',
    );
  });

  it('is counted with the edits that wait', async () => {
    await publish();
    await ask(await signedIn('new'));
    const visitor = await signedIn('moderator');
    expect(await html('/admin', { visitor })).toContain('Review queue (1<');
    expect(await html('/account', { visitor })).toContain('One question is waiting for review.');
  });

  it('hides a question everywhere at once, and shows it again', async () => {
    await publish();
    const question = await ask(await signedIn());
    // Every list and the page of the question are at the edge now.
    expect(await seenAt(FORM.text, question.id)).toEqual(expect.arrayContaining(EVERYWHERE));
    const moderator = await signedIn('moderator');
    expect((await decide(question, 'hide', moderator)).status).toBe(303);
    expect(await seenAt(FORM.text, question.id)).toEqual([]);
    expect((await get(questionPath(question.id))).status).toBe(404);

    const rows = await env.DB.prepare(
      'SELECT action, actor_id, target, detail FROM audit_log',
    ).all();
    expect(rows.results).toEqual([
      {
        action: 'question.hide',
        actor_id: moderator.id,
        target: question.id,
        detail: JSON.stringify({ status: ['open', 'hidden'], reason: 'Private details' }),
      },
    ]);
    const page = await html(`/admin/questions/${question.id}`, { visitor: moderator });
    expect(page).toContain('This question is hidden.');
    expect(page).toContain('Private details');

    await decide(await stored(question.id), 'show', moderator, { reason: 'It is fine' });
    expect(await seenAt(FORM.text, question.id)).toEqual(expect.arrayContaining(EVERYWHERE));
  });

  it('hides a question for good, also if a reader loads the list at that moment', async () => {
    await publish();
    const question = await ask(await signedIn());
    const moderator = await signedIn('moderator');
    // The list is read before the decision, and comes to the edge after it.
    const put = vi.spyOn(caches.default, 'put');
    const original = put.getMockImplementation();
    let hidden: Promise<unknown> | undefined;
    const store = Cache.prototype.put.bind(caches.default);
    put.mockImplementation(async (key, copy) => {
      put.mockImplementation(original ?? store);
      hidden = decide(question, 'hide', moderator);
      await hidden;
      await store(key, copy);
    });
    expect(await html('/questions')).toContain(FORM.text);
    expect(hidden).toBeDefined();
    expect(await statusOf(question)).toBe('hidden');
    expect(await seenAt(FORM.text, question.id)).toEqual([]);
  });

  it('closes a question without an answer, which then keeps its own page', async () => {
    await publish();
    const reviewer = await signedIn('trusted');
    for (const [action, text, words] of [
      ['close-duplicate', 'One?', 'someone had already asked the same'],
      ['close-unanswerable', 'Two?', 'nobody could answer it'],
    ] as const) {
      const question = await ask(reviewer, { text });
      expect((await decide(question, action, reviewer)).status).toBe(303);
      expect(await html('/elm-park')).not.toContain(text);
      expect(await html('/questions')).not.toContain(text);
      const page = await html(questionPath(question.id));
      expect(page).toContain(text);
      expect(page).toContain(words);
      expect(page).toContain('content="noindex"');
      await decide(await stored(question.id), 'reopen', reviewer);
      expect(await html('/elm-park')).toContain(text);
    }
  });

  it('needs the right role, a reason and the token', async () => {
    await publish();
    const author = await signedIn('new');
    const question = await ask(await signedIn('trusted'));
    const moderator = await signedIn('moderator');
    const path = `/admin/questions/${question.id}`;
    const form = { action: 'hide', reason: 'Spam', version: '1' };
    expect((await decide(question, 'hide', author)).status).toBe(403);
    expect((await decide(question, 'hide', { ...author, id: 'x' })).status).toBe(403);
    const reviewer = await signedIn('trusted', { id: 'u-second' });
    expect((await decide(question, 'hide', reviewer)).status).toBe(403);
    expect((await decide(question, 'hide', moderator, { reason: ' ' })).status).toBe(422);
    expect((await postForm(path, { ...form, csrf: 'old' }, { visitor: moderator })).status).toBe(
      403,
    );
    const signedOut = await postForm(path, form);
    expect(signedOut.status).toBe(401);
    expect(await signedOut.text()).not.toContain(FORM.text);
    expect((await decide(question, 'withdraw', moderator)).status).toBe(404);
    expect((await decide(question, 'approve', moderator)).status).toBe(409);
    expect(await statusOf(question)).toBe('open');
    expect(await count('audit_log')).toBe(0);
  });

  it('refuses first what the role does not allow, and then an old form', async () => {
    await publish();
    const question = await ask(await signedIn());
    const reviewer = await signedIn('trusted', { id: 'u-second' });
    expect((await decide(question, 'hide', reviewer, { version: 999 })).status).toBe(403);
    await decide(question, 'hide', await signedIn('moderator'));
    const old = { action: 'close-duplicate', version: '1', csrf: 'old' };
    const path = `/admin/questions/${question.id}`;
    expect((await postForm(path, old, { visitor: reviewer })).status).toBe(403);
    expect((await decide(question, 'close-duplicate', reviewer)).status).toBe(409);
  });

  it('shows the reasons of moderators only to moderators', async () => {
    await publish();
    const question = await ask(await signedIn());
    const moderator = await signedIn('moderator');
    await decide(question, 'hide', moderator, { reason: 'A private note' });
    await decide(await stored(question.id), 'show', moderator, { reason: 'Cleared later' });
    const path = `/admin/questions/${question.id}`;
    const all = await html(path, { visitor: moderator });
    expect(all).toContain('A private note');
    expect(all).toContain('Cleared later');
    const some = await html(path, { visitor: await signedIn('trusted', { id: 'u-second' }) });
    expect(some).toContain('hid the question');
    expect(some).not.toContain('A private note');
    expect(some).not.toContain('Cleared later');
  });

  it('fails if someone else was faster, and keeps the reason', async () => {
    await publish();
    const question = await ask(await signedIn());
    const moderator = await signedIn('moderator');
    await decide(question, 'close-duplicate', moderator);
    const late = await decide(question, 'hide', moderator, { reason: 'My reason' });
    expect(late.status).toBe(409);
    expect(await late.text()).toContain('My reason');
    expect(await statusOf(question)).toBe('closed');
    // Two at the same moment: the transaction lets one through.
    const now = await stored(question.id);
    const by = { actorId: moderator.id, reason: 'x', region: null };
    const outcomes = await Promise.all([
      changeQuestion(deps(), now, 'hide', by),
      changeQuestion(deps(), now, 'reopen', by),
    ]);
    expect(outcomes.map(({ status }) => status).sort()).toEqual(['changed', 'conflict']);
  });

  it('counts only if the person still has the role at that moment', async () => {
    await publish();
    const question = await ask(await signedIn());
    const former = await signedIn('new', { id: 'u-former' });
    const by = { actorId: former.id, reason: 'x', region: null };
    for (const step of ['hide', 'close-duplicate', 'withdraw'] as QuestionStep[])
      expect(await changeQuestion(deps(), question, step, by)).toEqual({ status: 'refused' });
    expect(await statusOf(question)).toBe('open');
  });

  it('says so if the page follows later, and the queue then does it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await publish();
    const question = await ask(await signedIn());
    const { html: store } = deps();
    const failing = deps({
      html: Object.assign(Object.create(store) as typeof store, {
        put: () => Promise.reject(new Error('no answer')),
      }),
    });
    const by = { actorId: admin.id, reason: 'x', region: null };
    const outcome = await changeQuestion(failing, question, 'hide', by);
    expect(outcome).toMatchObject({ status: 'changed', waiting: ['html/elm-park.html'] });
    expect(await waitingKeys()).toEqual(['html/elm-park.html']);
    await renderQueued(deps(), { early: true });
    expect(await seenAt(FORM.text, question.id)).toEqual([]);
  });
});

describe('withdrawing a question', () => {
  it('takes it off the site, whether it is open or waits', async () => {
    await publish();
    for (const level of ['trusted', 'new'] as const) {
      const author = await signedIn(level);
      const question = await ask(author);
      const response = await withdraw(question, author);
      expect(response.headers.get('location')).toBe(`/account/questions/${question.id}`);
      expect(await seenAt(FORM.text, question.id)).toEqual([]);
      expect(await html(`/account/questions/${question.id}`, { visitor: author })).toContain(
        'You withdrew this question',
      );
      // A second press changes nothing, and the same question can come again.
      expect((await withdraw(question, author)).status).toBe(303);
      await withdraw(await ask(author), author);
    }
  });

  it('is only for its author, with the token, and not after it was closed', async () => {
    await publish();
    const author = await signedIn('new');
    const question = await ask(author);
    const moderator = await signedIn('admin');
    expect((await withdraw(question, moderator)).status).toBe(404);
    expect((await withdraw(question, null)).status).toBe(401);
    expect((await withdraw(question, { ...author, csrf: 'old' })).status).toBe(403);
    expect(await statusOf(question)).toBe('waiting');
    await decide(question, 'approve', moderator);
    await decide(await stored(question.id), 'close-duplicate', moderator);
    const late = await withdraw(question, author);
    expect(late.status).toBe(409);
    expect(await late.text()).toContain('Someone else changed this question');
    expect(await statusOf(question)).toBe('closed');
  });

  it('wins over an approval at the same moment', async () => {
    await publish();
    const author = await signedIn('new');
    const question = await ask(author);
    const reviewer = await signedIn('trusted');
    const find = vi.spyOn(D1QuestionRepository.prototype, 'change');
    find.mockImplementationOnce(async (...args) => {
      await decide(question, 'approve', reviewer);
      return questions().change(...args);
    });
    expect((await withdraw(question, author)).status).toBe(303);
    expect(await statusOf(question)).toBe('withdrawn');
    expect(await seenAt(FORM.text, question.id)).toEqual([]);
  });
});

/** The fields of the editor for Elm Park, with some questions ticked. */
const editForm = (base: string, ticked: readonly Question[], body = 'Ann dug it.') => ({
  base_revision_id: base,
  title: PARK.title,
  type: PARK.type,
  place_type: PARK.place_type,
  area: PARK.area,
  body,
  edit_summary: 'Added who dug it',
  action: 'publish',
  ...Object.fromEntries(ticked.map(({ id }) => [`answers_${id}`, '1'])),
});

describe('an edit that answers a question', () => {
  it('closes it in the same step, and both lead to each other', async () => {
    const base = await publish();
    const visitor = await signedIn('trusted', { name: 'Sam' });
    const question = await ask(visitor);
    const other = await ask(visitor, { text: 'And the trees?' });
    const response = await postForm('/edit/elm-park', editForm(base, [question]), { visitor });
    expect(response.status).toBe(303);

    expect(await stored(question.id)).toMatchObject({ status: 'closed', closedAs: 'answered' });
    expect(await statusOf(other)).toBe('open');
    const page = await html('/elm-park');
    expect(page).toContain('Ann dug it.');
    expect(page).not.toContain(FORM.text);
    expect(page).toContain('And the trees?');
    expect(await html('/questions')).not.toContain(FORM.text);
    const [answer] = await questions().answeringEdits(question.id);
    expect(await html(questionPath(question.id))).toContain(
      `href="/edit/elm-park/revisions/${answer?.revisionId}"`,
    );
    const link = `<a href="/questions/${question.id}">${FORM.text}</a>`;
    expect(await html('/edit/elm-park/history')).toContain(link);
    expect(await html(`/edit/elm-park/revisions/${answer?.revisionId}`)).toContain(link);
    expect(await waitingKeys()).toEqual([]);
  });

  it('starts in the editor with the question ticked, also after signing in', async () => {
    await publish();
    const visitor = await signedIn();
    const question = await ask(visitor);
    const path = `/edit/elm-park?question=${question.id}`;
    expect((await get(path)).headers.get('location')).toBe(
      `/login?next=${encodeURIComponent(path)}`,
    );
    const box = `name="answers_${question.id}" value="1"`;
    expect(await html(path, { visitor })).toContain(`${box} checked>`);
    expect(await html('/edit/elm-park', { visitor })).toContain(`${box}>`);
    // Anything else in the address is ignored.
    const odd = await get('/edit/elm-park?question=%22%3E%3Cb%3E');
    expect(odd.headers.get('location')).toBe(`/login?next=${encodeURIComponent('/edit/elm-park')}`);
  });

  it('keeps its ticks in a preview and after a problem', async () => {
    const base = await publish();
    const visitor = await signedIn();
    const question = await ask(visitor);
    const checked = `name="answers_${question.id}" value="1" checked>`;
    const form = editForm(base, [question]);
    for (const [status, fields, who] of [
      [200, { action: 'preview' }, visitor],
      [422, { title: '' }, visitor],
      [409, { base_revision_id: 'rev-old' }, visitor],
      [401, {}, null],
    ] as const) {
      const response = await postForm('/edit/elm-park', { ...form, ...fields }, { visitor: who });
      expect(response.status).toBe(status);
      expect(await response.text()).toContain(checked);
    }
    expect(await statusOf(question)).toBe('open');
  });

  it('that waits keeps its ticks, and the approval closes the question', async () => {
    const base = await publish();
    const question = await ask(await signedIn());
    const author = await signedIn('new');
    await postForm('/edit/elm-park', editForm(base, [question]), { visitor: author });
    expect(await statusOf(question)).toBe('open');
    expect(await html('/elm-park')).toContain(FORM.text);
    expect(await count('question_edits')).toBe(0);

    const reviewer = await signedIn('moderator');
    const queue = await html('/admin/review', { visitor: reviewer });
    expect(queue).toContain('Questions that this edit answers');
    const id = /action="\/admin\/review\/([^"]+)"/.exec(queue)?.[1] ?? '';
    const approved = await postForm(
      `/admin/review/${id}`,
      { action: 'approve' },
      { visitor: reviewer },
    );
    expect(approved.status).toBe(303);
    expect(await stored(question.id)).toMatchObject({ status: 'closed', closedAs: 'answered' });
    expect(await html('/elm-park')).not.toContain(FORM.text);
    expect((await questions().answeringEdits(question.id)).map((a) => a.revisionId)).toEqual([id]);
  });

  it('that is rejected leaves the question open', async () => {
    const base = await publish();
    const question = await ask(await signedIn());
    const author = await signedIn('new');
    await postForm('/edit/elm-park', editForm(base, [question]), { visitor: author });
    const reviewer = await signedIn('moderator');
    const queue = await html('/admin/review', { visitor: reviewer });
    const id = /action="\/admin\/review\/([^"]+)"/.exec(queue)?.[1] ?? '';
    await postForm(`/admin/review/${id}`, { action: 'reject' }, { visitor: reviewer });
    expect(await statusOf(question)).toBe('open');
    expect(await count('question_edits')).toBe(0);
  });

  it.each([
    ['hidden', 'hide'],
    ['withdrawn', 'withdraw'],
    ['closed', 'close-duplicate'],
  ] as const)('goes live if the question was %s while the edit waited', async (status, step) => {
    await publish();
    const author = await signedIn('admin');
    const question = await ask(author);
    const newcomer = await signedIn('new');
    const standing = {
      id: newcomer.id,
      trustLevel: 'new',
      publishedEditCount: 0,
      status: 'active',
    } as const;
    const edit = await publish('elm-park', 'Ann dug it.', {
      author: standing,
      questionIds: [question.id],
    });
    const by = { actorId: author.id, reason: 'x', region: null };
    expect((await changeQuestion(deps(), question, step, by)).status).toBe('changed');
    const approved = await approveRevision(deps(), edit, admin);
    expect(approved.ok).toBe(true);
    expect(await html('/elm-park')).toContain('Ann dug it.');
    expect(await statusOf(question)).toBe(status);
    expect(await count('question_edits')).toBe(0);
    if (status !== 'closed') expect(await seenAt(FORM.text, question.id)).toEqual([]);
  });

  it('goes live if someone else answered the question first', async () => {
    const base = await publish();
    const visitor = await signedIn();
    const question = await ask(visitor);
    await postForm('/edit/elm-park', editForm(base, [question]), { visitor });
    const { revisionId } = (await questions().answeringEdits(question.id))[0]!;
    // The second person has the newest text, and a form from when the question was open.
    const second = await postForm(
      '/edit/elm-park',
      editForm(revisionId, [question], 'Ann dug it in 1902.'),
      { visitor },
    );
    expect(second.status).toBe(303);
    expect(await html('/elm-park')).toContain('Ann dug it in 1902.');
    expect(await questions().answeringEdits(question.id)).toHaveLength(1);
  });

  it('goes live if the question is hidden between the plan and the transaction', async () => {
    await publish();
    const visitor = await signedIn('admin');
    const question = await ask(visitor);
    const slow = deps();
    const pause = pauseBefore(slow.repo, 'publishRevision');
    const work = publish('elm-park', 'Ann dug it.', { deps: slow, questionIds: [question.id] });
    await pause.reachedBy(work);
    const by = { actorId: visitor.id, reason: 'x', region: null };
    await changeQuestion(deps(), question, 'hide', by);
    pause.resume();
    await work;
    expect(await statusOf(question)).toBe('hidden');
    expect(await html('/elm-park')).toContain('Ann dug it.');
    expect(await seenAt(FORM.text, question.id)).toEqual([]);
    expect(await waitingKeys()).toEqual([]);
  });

  it('shows a question that comes between the plan and the transaction', async () => {
    await publish();
    const visitor = await signedIn('admin');
    const slow = deps();
    const pause = pauseBefore(slow.repo, 'publishRevision');
    const work = publish('elm-park', 'New text.', { deps: slow });
    await pause.reachedBy(work);
    await ask(visitor);
    pause.resume();
    await work;
    const page = await html('/elm-park');
    expect(page).toContain('New text.');
    expect(page).toContain(FORM.text);
    expect(await waitingKeys()).toEqual([]);
  });

  it('that waits forgets a question that was closed before, and never closes it later', async () => {
    await publish();
    const visitor = await signedIn('admin');
    const question = await ask(visitor);
    const by = { actorId: visitor.id, reason: '', region: null };
    await changeQuestion(deps(), question, 'close-duplicate', by);
    const { id } = await signedIn('new');
    const edit = await publish('elm-park', 'Ann dug it.', {
      author: { id, trustLevel: 'new', publishedEditCount: 0, status: 'active' },
      questionIds: [question.id],
    });
    await changeQuestion(deps(), await stored(question.id), 'reopen', by);
    expect((await approveRevision(deps(), edit, admin)).ok).toBe(true);
    expect(await statusOf(question)).toBe('open');
    expect(await count('question_edits')).toBe(0);
  });

  it('closes nothing if someone protects the page at that moment, until a moderator approves', async () => {
    await publish();
    const moderator = await signedIn('admin');
    const author = await signedIn();
    const question = await ask(author);
    const slow = deps();
    const pause = pauseBefore(slow.repo, 'publishRevision');
    const work = submitRevision(
      slow,
      revision('elm-park', source(PARK, 'Ann dug it.'), {
        author: { id: author.id, trustLevel: 'trusted', publishedEditCount: 9, status: 'active' },
        questionIds: [question.id],
      }),
    );
    await pause.reachedBy(work);
    const protection = new D1PageProtection(env.DB);
    const page = await protection.find('elm-park');
    const by = {
      actorId: moderator.id,
      reason: 'x',
      region: null,
      now: new Date(),
      newId: () => 'a1',
    };
    expect(await protection.change(page!, true, by)).toBe('changed');
    pause.resume();
    const result = await work;
    expect(result).toMatchObject({ ok: true, status: 'pending' });
    expect(await statusOf(question)).toBe('open');
    expect(await count('question_edits')).toBe(0);
    const edit = result.ok ? result.revisionId : '';
    expect((await approveRevision(deps(), edit, { ...admin, id: moderator.id })).ok).toBe(true);
    expect(await statusOf(question)).toBe('closed');
  });

  it('answers nothing when someone restores it', async () => {
    await publish();
    const visitor = await signedIn('admin');
    const question = await ask(visitor);
    const answer = await publish('elm-park', 'One.', { questionIds: [question.id] });
    const by = { actorId: visitor.id, reason: '', region: null };
    await changeQuestion(deps(), await stored(question.id), 'reopen', by);
    const current = await publish('elm-park', 'Two.');
    const restored = await postForm(
      `/edit/elm-park/revisions/${answer}/restore`,
      { base_revision_id: current },
      { visitor },
    );
    expect(restored.status).toBe(303);
    expect(await html('/elm-park')).toContain('One.');
    expect(await statusOf(question)).toBe('open');
    expect(await questions().answeringEdits(question.id)).toHaveLength(1);
  });

  it('answers only questions about its own page', async () => {
    await publish();
    await publish('diner', 'Eggs.', { fields: { ...PARK, title: 'Diner' } });
    const question = await ask(await signedIn(), { page: 'diner' });
    await publish('elm-park', 'New.', { questionIds: [question.id, 'f'.repeat(32), "'"] });
    expect(await statusOf(question)).toBe('open');
    const ids = env.DB.prepare('SELECT DISTINCT question_ids AS ids FROM revisions');
    expect((await ids.all()).results).toEqual([{ ids: '[]' }]);
  });

  it('can answer a question again that someone opened again', async () => {
    await publish();
    const visitor = await signedIn('admin');
    const question = await ask(visitor);
    const by = { actorId: visitor.id, reason: '', region: null };
    await publish('elm-park', 'One.', { questionIds: [question.id] });
    await changeQuestion(deps(), await stored(question.id), 'reopen', by);
    expect(await html('/elm-park')).toContain(FORM.text);
    await publish('elm-park', 'Two.', { questionIds: [question.id] });
    expect(await questions().answeringEdits(question.id)).toHaveLength(2);
    expect(await html(questionPath(question.id))).toContain('The edits that answered it');
  });

  it('shows in the history only that it answered something once the question is hidden', async () => {
    await publish();
    const visitor = await signedIn('admin');
    const question = await ask(visitor);
    await publish('elm-park', 'One.', { questionIds: [question.id] });
    const by = { actorId: visitor.id, reason: 'x', region: null };
    await changeQuestion(deps(), await stored(question.id), 'hide', by);
    const history = await html('/edit/elm-park/history');
    expect(history).toContain('Answered a question that was removed later');
    expect(await seenAt(FORM.text, question.id)).toEqual([]);
    // It comes back closed, as it was.
    await changeQuestion(deps(), await stored(question.id), 'show', by);
    expect(await stored(question.id)).toMatchObject({ status: 'closed', closedAs: 'answered' });
    expect(await html('/edit/elm-park/history')).toContain(FORM.text);
  });
});

describe('the database', () => {
  const refuses = (sql: string, ...values: unknown[]) =>
    expect(
      env.DB.prepare(sql)
        .bind(...values)
        .run(),
      sql,
    ).rejects.toThrow();

  it('never changes the record of an answer, the ticks of an edit or the words of a question', async () => {
    await publish();
    const question = await ask(await signedIn());
    await publish('elm-park', 'One.', { questionIds: [question.id] });
    await refuses("UPDATE question_edits SET text = 'x'");
    await refuses('DELETE FROM question_edits');
    await refuses("UPDATE revisions SET question_ids = '[]'");
    await refuses('DELETE FROM questions');
    for (const column of ['id', 'text', 'type', 'section', 'page_slug', 'author_id', 'created_at'])
      await refuses(`UPDATE questions SET ${column} = ${column}`);
  });

  it('allows only the steps that the code has', async () => {
    await publish();
    const visitor = await signedIn('admin');
    const question = await ask(visitor);
    const set = (status: string) =>
      refuses('UPDATE questions SET status = ? WHERE id = ?', status, question.id);
    await set('waiting');
    await set('rejected');
    // A closed question says why.
    await set('closed');
    const by = { actorId: visitor.id, reason: '', region: null };
    await changeQuestion(deps(), question, 'withdraw', by);
    for (const status of ['open', 'waiting', 'closed', 'hidden']) await set(status);
  });

  it('raises the site version with every change that readers can see', async () => {
    await publish();
    const { repo } = deps();
    const visitor = await signedIn('admin');
    const newcomer = await signedIn('new');
    let last = await repo.siteVersion();
    const rises = async () => {
      const now = await repo.siteVersion();
      const isHigher = now > last;
      last = now;
      return isHigher;
    };
    const question = await ask(visitor);
    expect(await rises()).toBe(true);
    const waiting = await ask(newcomer);
    expect(await rises()).toBe(false);
    const by = { actorId: visitor.id, reason: '', region: null };
    await changeQuestion(deps(), waiting, 'reject', by);
    expect(await rises()).toBe(false);
    await changeQuestion(deps(), question, 'close-duplicate', by);
    expect(await rises()).toBe(true);
  });
});

describe('a site that already has a page named questions', () => {
  it('can be rebuilt once the page is gone, as the docs describe', async () => {
    const id = await publish('elm-park', 'See [[questions]].');
    await env.DB.prepare(
      `INSERT INTO pages (slug, title, type, current_revision_id, created_at, updated_at)
       SELECT 'questions', 'Questions', 'topic', current_revision_id, created_at, updated_at
       FROM pages WHERE slug = 'elm-park'`,
    ).run();
    for (const [table, columns] of [
      ['page_links', ['from_slug', 'to_slug']],
      ['page_tags', ['page_slug', 'tag']],
      ['page_event_categories', ['page_slug', 'category']],
    ] as const)
      await env.DB.prepare(
        `INSERT INTO ${table} (${columns.join(', ')}) VALUES ('questions', 'x')`,
      ).run();
    await env.DB.prepare("INSERT INTO protected_pages (slug) VALUES ('questions')").run();
    await expect(rebuildAll(deps())).rejects.toThrow(
      'These pages use a slug that the engine or the area path reserves: questions.',
    );

    const [guide = ''] = Object.values(
      import.meta.glob('../../../docs/deploying.md', {
        query: '?raw',
        import: 'default',
        eager: true,
      }),
    );
    const section = guide.slice(guide.indexOf('### If the site already has a page named'));
    const sql = /```sql\n(.*?)```/s.exec(section)?.[1] ?? '';
    const statements = sql.split(';').map((statement) => statement.trim());
    expect(statements).toHaveLength(8);
    for (const statement of statements.filter(Boolean)) await env.DB.prepare(statement).run();
    expect(await rebuildAll(deps())).toContain('html/elm-park.html');
    expect(await deps().repo.getRevision(id)).not.toBeNull();
    expect(await html('/questions')).toContain('<h1>Open questions</h1>');
  });
});
