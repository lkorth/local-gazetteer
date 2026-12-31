import type { AnswerStep, AnswerToQuestion, Question, QuestionStep } from '@local-gazetteer/core';
import { RATE_LIMITS, questionPath } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublishDeps } from '../src/index.js';
import {
  D1AnswerRepository,
  D1QuestionRepository,
  LocalCachePurger,
  answerQuestion,
  askQuestion,
  changeAnswer,
  changeQuestion,
  renderQueued,
  submitRevision,
} from '../src/index.js';
import { cacheKeyFor } from '../src/serve.js';
import { ORIGIN, admin, makeDeps, pauseBefore, revision, source, waitingKeys } from './helpers.js';
import type { RequestOptions, Visitor } from './http.js';
import { get, postForm, signedIn } from './http.js';

// Answers in plain words (decision 0027). `questions.test.ts` has the questions and the edits.

afterEach(() => vi.restoreAllMocks());

const questions = () => new D1QuestionRepository(env.DB);
const answers = () => new D1AnswerRepository(env.DB);
/** They purge the same edge that the routes fill. */
const deps = (overrides: Partial<PublishDeps> = {}) =>
  makeDeps({
    newId: () => crypto.randomUUID(),
    now: () => new Date(),
    purger: new LocalCachePurger(caches.default, ORIGIN),
    ...overrides,
  });

const PARK = { title: 'Elm Park', type: 'place', place_type: 'park', area: 'old-town' };
const TEXT = 'Ann dug it.';
const FLAG = 'Answered, page needs an edit</span>';
const BY_ADMIN = { actorId: admin.id, reason: 'x', region: null };

async function publish(body = 'A park.', questionIds: string[] = []): Promise<string> {
  const result = await submitRevision(
    deps(),
    revision('elm-park', source(PARK, body), { questionIds }),
  );
  if (!result.ok) throw new Error(result.errors.join('; '));
  return result.revisionId;
}

const storedQuestion = async (id: string): Promise<Question> => {
  const question = await questions().find(id);
  if (!question) throw new Error(`There is no question ${id}`);
  return question;
};

/** Publishes Elm Park, if nobody did, and asks a question about it. */
async function openQuestion(text = 'Who dug the pond?'): Promise<Question> {
  if (!(await deps().repo.getPage('elm-park'))) await publish();
  const asked = await askQuestion(
    deps(),
    'elm-park',
    { text, type: 'missing', section: null },
    admin,
  );
  if (asked.status !== 'stored') throw new Error(asked.status);
  return storedQuestion(asked.id);
}

const send = (
  question: Pick<Question, 'id'>,
  visitor: Visitor | null,
  text = TEXT,
  options: RequestOptions & { csrf?: string } = {},
) => {
  const { csrf, ...request } = options;
  return postForm(
    '/account/answers/new',
    { question: question.id, text, ...(csrf === undefined ? {} : { csrf }) },
    { visitor, ...request },
  );
};

async function stored(id: string): Promise<AnswerToQuestion> {
  const answer = await answers().find(id);
  if (!answer) throw new Error(`There is no answer ${id}`);
  return answer;
}

/** Sends an answer that the site has to take. */
async function reply(question: Question, visitor: Visitor, text = TEXT) {
  const response = await send(question, visitor, text);
  expect(response.status).toBe(303);
  const location = response.headers.get('location') ?? '';
  return stored(/^\/account\/answers\/([0-9a-f]{32})$/.exec(location)?.[1] ?? '');
}

const decide = (
  answer: AnswerToQuestion,
  action: string,
  visitor: Visitor | null,
  { reason = 'Private details', version = answer.version, csrf = visitor?.csrf ?? '' } = {},
) =>
  postForm(
    `/admin/answers/${answer.id}`,
    { action, reason, version: String(version), csrf },
    { visitor },
  );

const withdraw = (answer: AnswerToQuestion, visitor: Visitor | null) =>
  postForm(`/account/answers/${answer.id}/withdraw`, {}, { visitor });

/** Does something in the middle of the next request, before it calls this method of the answers. */
function justBefore(method: 'change' | 'published', what: () => Promise<unknown>) {
  const original = D1AnswerRepository.prototype[method] as (...args: unknown[]) => Promise<never>;
  vi.spyOn(D1AnswerRepository.prototype, method).mockImplementationOnce(async function (
    this: D1AnswerRepository,
    ...args: unknown[]
  ) {
    await what();
    return original.apply(this, args);
  });
}

const count = async (table: string) =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>('n')) ?? 0;

const html = async (path: string, options: RequestOptions = {}) =>
  (await get(path, options)).text();

const PUBLIC_PATHS = [
  '/',
  '/elm-park',
  '/recent',
  '/questions',
  '/questions?show=answered',
  '/questions?about=elm-park',
  '/search?q=dug',
  '/edit/elm-park/history',
];

/** The addresses, stored files and cached answers that hold these words. */
async function seenAt(words: string, { id }: Question): Promise<string[]> {
  const found: string[] = [];
  for (const path of [...PUBLIC_PATHS, questionPath(id)])
    if ((await html(path)).includes(words)) found.push(path);
  const { objects } = await env.CONTENT.list();
  for (const { key } of objects) {
    const file = await env.CONTENT.get(key);
    if (file && (await file.text()).includes(words)) found.push(key);
  }
  for (const path of PUBLIC_PATHS) {
    const copy = await caches.default.match(cacheKeyFor(ORIGIN, path));
    if (copy && (await copy.text()).includes(words)) found.push(`the edge: ${path}`);
  }
  return found;
}

/** Where readers see that an open question has an answer. */
const FLAGGED = [
  '/elm-park',
  '/questions',
  '/questions?show=answered',
  '/questions?about=elm-park',
];

describe('answering a question in plain words', () => {
  it('shows the answer with its author, and leaves the question open with the flag', async () => {
    const question = await openQuestion();
    const visitor = await signedIn('trusted', { name: 'Zoe' });
    expect(await html(questionPath(question.id))).toContain(
      `href="/account/answers/new?question=${question.id}"`,
    );
    expect(await html(`/account/answers/new?question=${question.id}`, { visitor })).toContain(
      question.text,
    );
    const answer = await reply(question, visitor);
    expect(answer).toMatchObject({ text: TEXT, authorName: 'Zoe', status: 'published' });
    // The words and the name are only on the page of the question.
    expect(await seenAt(TEXT, question)).toEqual([questionPath(question.id)]);
    expect(await seenAt('Zoe', question)).toEqual([questionPath(question.id)]);
    const flagged = await seenAt(FLAG, question);
    expect(flagged).toEqual(expect.arrayContaining([...FLAGGED, questionPath(question.id)]));
    expect(await storedQuestion(question.id)).toMatchObject({ status: 'open', answerCount: 1 });
    expect(await waitingKeys()).toEqual([]);
    expect(await html(`/account/answers/${answer.id}`, { visitor })).toContain(
      'Everyone can see your answer below the question.',
    );
    expect(await html('/account', { visitor })).toContain(`href="/account/answers/${answer.id}"`);
  });

  it('keeps the words exactly, with their lines, and never reads them as markup', async () => {
    const question = await openQuestion();
    const answer = await reply(
      question,
      await signedIn(),
      '<script>alert(1)</script> [[Elm Park]]\r\nhttps://a.example\r\n\r\n\r\n**x**  ',
    );
    expect(answer.text).toBe('<script>alert(1)</script> [[Elm Park]]\nhttps://a.example\n\n**x**');
    const page = await html(questionPath(question.id));
    expect(page).toContain(
      '<p>&lt;script&gt;alert(1)&lt;/script&gt; [[Elm Park]]<br>https://a.example</p><p>**x**</p>',
    );
    expect(page).not.toContain('href="https://a.example');
  });

  it('lets the answer of a new account wait, and only its author and reviewers see it', async () => {
    const question = await openQuestion();
    const author = await signedIn('new');
    const answer = await reply(question, author);
    expect(answer.status).toBe('waiting');
    expect(await seenAt(TEXT, question)).toEqual([]);
    expect(await seenAt(FLAG, question)).toEqual([]);

    const reviewer = await signedIn('trusted');
    const other = await signedIn('new', { id: 'u-other' });
    for (const [path, visitor, status] of [
      [`/account/answers/${answer.id}`, author, 200],
      [`/account/answers/${answer.id}`, other, 404],
      [`/account/answers/${answer.id}`, reviewer, 404],
      [`/account/answers/${answer.id}`, null, 303],
      [`/admin/answers/${answer.id}`, reviewer, 200],
      [`/admin/answers/${answer.id}`, author, 403],
      [`/admin/answers/${answer.id}`, null, 303],
    ] as const) {
      const response = await get(path, { visitor });
      expect(response.status, `${path} for ${visitor?.id}`).toBe(status);
      expect(response.headers.get('cache-control'), path).toBe('no-store');
    }
    expect(await html('/admin/review', { visitor: reviewer })).toContain(TEXT);
    expect(await html('/admin/review', { visitor: reviewer })).toContain('Review queue (1<');
    expect(await html('/account', { visitor: reviewer })).toContain(
      'One answer is waiting for review.',
    );
  });

  it('gives the text back after every problem', async () => {
    const question = await openQuestion();
    const visitor = await signedIn();
    const text = 'Ann <dug> it';
    for (const [status, response] of [
      [401, send(question, null, text)],
      [403, send(question, visitor, text, { csrf: 'old' })],
      [422, send(question, visitor, `${text}${'x'.repeat(2000)}`)],
    ] as const) {
      const answer = await response;
      expect(answer.status).toBe(status);
      expect(answer.headers.get('cache-control')).toBe('no-store');
      expect(await answer.text()).toMatch(/\nAnn &lt;dug&gt; itx*<\/textarea>/);
    }
    expect((await send(question, visitor, ' \n ')).status).toBe(422);
    const other = { originHeader: 'https://evil.example' };
    expect((await send(question, visitor, text, other)).status).toBe(403);
    expect(await count('question_answers')).toBe(0);
  });

  it.each(['close-duplicate', 'withdraw', 'hide'] as const)(
    'gives the text back if the question changed since the form opened: %s',
    async (step: QuestionStep) => {
      const question = await openQuestion();
      const visitor = await signedIn();
      expect((await changeQuestion(deps(), question, step, BY_ADMIN)).status).toBe('changed');
      const isClosed = step === 'close-duplicate';
      for (const by of [visitor, null]) {
        const response = await send(question, by);
        expect(response.status).toBe(409);
        const page = await response.text();
        expect(page).toContain(`\n${TEXT}</textarea>`);
        expect(page.includes('Someone closed this question')).toBe(isClosed);
        expect(page).not.toContain(question.text);
      }
      const form = await get(`/account/answers/new?question=${question.id}`, { visitor });
      expect(form.status).toBe(isClosed ? 303 : 404);
      expect(await count('question_answers')).toBe(0);
      expect(await env.DB.prepare('SELECT SUM(count) AS n FROM rate_limits').first('n')).toBe(0);
    },
  );

  it('does not happen if someone hides the question during the request', async () => {
    const question = await openQuestion();
    const slow = deps();
    const pause = pauseBefore(slow.answers, 'insert');
    const work = answerQuestion(slow, question, TEXT, admin);
    await pause.reachedBy(work);
    await changeQuestion(deps(), question, 'hide', BY_ADMIN);
    pause.resume();
    expect(await work).toEqual({ status: 'not-open' });
    expect(await count('question_answers')).toBe(0);
    expect(await waitingKeys()).toEqual([]);
  });

  it('stores a form that comes twice only once, also after the question was closed', async () => {
    const question = await openQuestion();
    const visitor = await signedIn();
    const responses = await Promise.all([1, 2, 3].map(() => send(question, visitor)));
    const locations = new Set(responses.map((r) => r.headers.get('location')));
    expect([...locations]).toEqual([expect.stringMatching(/^\/account\/answers\/[0-9a-f]{32}$/)]);
    expect(await count('question_answers')).toBe(1);
    expect(
      await env.DB.prepare("SELECT count FROM rate_limits WHERE key LIKE 'answer:%'").first(
        'count',
      ),
    ).toBe(1);
    // The first form worked, so the second one must not say that the answer isn't saved.
    await changeQuestion(deps(), await storedQuestion(question.id), 'close-answered', BY_ADMIN);
    const late = await send(question, visitor);
    expect([...locations]).toEqual([late.headers.get('location')]);
    expect(await waitingKeys()).toEqual([]);
  });

  it('is refused for an account that was suspended, and waits for one that lost its role', async () => {
    const question = await openQuestion();
    const before = { trustLevel: 'trusted', publishedEditCount: 0, status: 'active' } as const;
    const gone = await signedIn('trusted', { id: 'u-gone', status: 'suspended' });
    expect(await answerQuestion(deps(), question, TEXT, { ...before, id: gone.id })).toEqual({
      status: 'refused',
    });
    const sam = await signedIn('new', { id: 'u-sam' });
    expect(await answerQuestion(deps(), question, TEXT, { ...before, id: sam.id })).toMatchObject({
      status: 'stored',
      isPublished: false,
    });
    expect(await seenAt(TEXT, question)).toEqual([]);
  });

  it('has a limit of its own for each account and day', async () => {
    const question = await openQuestion();
    const visitor = await signedIn('new');
    const { requests } = RATE_LIMITS.answerNew;
    await reply(question, visitor);
    await env.DB.prepare('UPDATE rate_limits SET count = ?').bind(requests).run();
    const refused = await send(question, visitor, 'One more');
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    const page = await refused.text();
    expect(page).toContain(`You’ve reached your limit of ${requests} answers a day.`);
    expect(page).toContain('\nOne more</textarea>');
    // A question that takes no answers anymore is the real problem, and waiting doesn't help.
    await changeQuestion(deps(), await storedQuestion(question.id), 'hide', BY_ADMIN);
    const late = await send(question, visitor, 'One more');
    expect(late.status).toBe(409);
    expect(late.headers.has('retry-after')).toBe(false);
    expect(await late.text()).toContain('\nOne more</textarea>');
    const ask = { page: 'elm-park', text: 'And the trees?', type: 'missing', section: '' };
    expect((await postForm('/account/questions/new', ask, { visitor })).status).toBe(303);
  });

  it('leads someone who has to sign in back to the form', async () => {
    const question = await openQuestion();
    const path = `/account/answers/new?question=${question.id}`;
    expect((await get(path)).headers.get('location')).toBe(
      `/login?next=${encodeURIComponent(path)}`,
    );
    expect((await get('/account/answers/new?question=x')).status).toBe(404);
  });
});

describe('a decision about an answer', () => {
  it('publishes one that waits, and never counts toward the trusted role', async () => {
    const author = await signedIn('new');
    const reviewer = await signedIn('trusted');
    const question = await openQuestion();
    for (let n = 0; n <= testConfig.moderation.editsUntilTrusted; n++) {
      const answer = await reply(question, author, `Answer ${n}`);
      expect(answer.status).toBe('waiting');
      const response = await decide(answer, 'approve', reviewer);
      expect(response.headers.get('location')).toBe('/admin/review');
    }
    expect(await seenAt('Answer 0', question)).toEqual([questionPath(question.id)]);
    expect(await seenAt(FLAG, question)).toEqual(expect.arrayContaining(FLAGGED));
  });

  it('hides an answer everywhere at once, and the flag with the last one', async () => {
    const question = await openQuestion();
    const visitor = await signedIn();
    const [first, second] = [await reply(question, visitor), await reply(question, visitor, 'Bob')];
    expect(await seenAt(TEXT, question)).toEqual([questionPath(question.id)]);
    const moderator = await signedIn('moderator');
    expect((await decide(first, 'hide', moderator)).headers.get('location')).toBe(
      `/admin/answers/${first.id}`,
    );
    expect(await seenAt(TEXT, question)).toEqual([]);
    expect(await seenAt(FLAG, question)).toEqual(expect.arrayContaining(FLAGGED));
    await decide(second, 'hide', moderator);
    expect(await seenAt(FLAG, question)).toEqual([]);
    expect(await html('/elm-park')).toContain('Answer this question');

    const { results } = await env.DB.prepare(
      'SELECT action, target, detail FROM audit_log ORDER BY rowid LIMIT 1',
    ).all();
    expect(results).toEqual([
      {
        action: 'answer.hide',
        target: first.id,
        detail: JSON.stringify({ status: ['published', 'hidden'], reason: 'Private details' }),
      },
    ]);
    await decide(await stored(first.id), 'show', moderator, { reason: 'It is fine' });
    expect(await seenAt(TEXT, question)).toEqual([questionPath(question.id)]);
    expect(await waitingKeys()).toEqual([]);
  });

  it('shows the reasons, and answers that readers do not see, only to moderators', async () => {
    const question = await openQuestion();
    const answer = await reply(question, await signedIn());
    const moderator = await signedIn('moderator');
    await decide(answer, 'hide', moderator, { reason: 'A private note' });
    const reviewer = await signedIn('trusted', { id: 'u-second' });
    const paths = [`/admin/answers/${answer.id}`, `/admin/questions/${question.id}`];
    expect(await html(paths[0]!, { visitor: moderator })).toContain('A private note');
    expect(await html(paths[1]!, { visitor: moderator })).toContain(TEXT);
    expect((await get(paths[0]!, { visitor: reviewer })).headers.get('location')).toBe(
      '/admin/review',
    );
    expect(await html(paths[1]!, { visitor: reviewer })).not.toContain(TEXT);
    await decide(await stored(answer.id), 'show', moderator, { reason: 'Cleared later' });
    const page = await html(paths[0]!, { visitor: reviewer });
    expect(page).toContain('hid the answer');
    expect(page).not.toContain('A private note');
    expect(page).not.toContain('Cleared later');
  });

  it('needs the right role, a reason and the token', async () => {
    const question = await openQuestion();
    const answer = await reply(question, await signedIn());
    const moderator = await signedIn('moderator');
    const reviewer = await signedIn('trusted', { id: 'u-second' });
    const statuses = [
      (await decide(answer, 'hide', await signedIn('new'))).status,
      (await decide(answer, 'hide', reviewer)).status,
      (await decide(answer, 'hide', moderator, { reason: ' ' })).status,
      (await decide(answer, 'hide', moderator, { csrf: 'old' })).status,
      (await decide(answer, 'hide', moderator, { version: 9 })).status,
      (await decide(answer, 'approve', moderator)).status,
      (await decide(answer, 'withdraw', moderator)).status,
    ];
    expect(statuses).toEqual([403, 403, 422, 403, 409, 409, 404]);
    const signedOut = await decide(answer, 'hide', null, { reason: 'My reason' });
    expect(signedOut.status).toBe(401);
    const page = await signedOut.text();
    expect(page).toContain('My reason</textarea>');
    expect(page).not.toContain(TEXT);
    expect((await stored(answer.id)).status).toBe('published');
    expect(await count('audit_log')).toBe(0);
  });

  it('lets one of two through at the same moment, and only with the role at that moment', async () => {
    const question = await openQuestion();
    const answer = await reply(question, await signedIn('new'));
    const outcomes = await Promise.all([
      changeAnswer(deps(), answer, 'approve', BY_ADMIN),
      changeAnswer(deps(), answer, 'reject', BY_ADMIN),
    ]);
    expect(outcomes.map(({ status }) => status).sort()).toEqual(['changed', 'conflict']);
    const former = await signedIn('new', { id: 'u-former' });
    const by = { ...BY_ADMIN, actorId: former.id };
    const now = await stored(answer.id);
    const steps: AnswerStep[] = now.status === 'published' ? ['hide', 'withdraw'] : ['show'];
    for (const step of steps)
      expect(await changeAnswer(deps(), now, step, by)).toEqual({ status: 'refused' });
  });

  it.each([
    ['approve', 'hide'],
    ['reject', 'hide'],
    ['approve', 'withdraw'],
    ['reject', 'withdraw'],
  ] as const)(
    'is not for a trusted editor once the question is gone, also during the request: %s, %s',
    async (action, step) => {
      const question = await openQuestion();
      const answer = await reply(question, await signedIn('new'));
      const editor = await signedIn('trusted');
      justBefore('change', async () => {
        expect((await changeQuestion(deps(), question, step, BY_ADMIN)).status).toBe('changed');
      });
      const response = await decide(answer, action, editor);
      expect(response.status).toBe(409);
      expect(await response.text()).toContain('Someone else decided first');
      expect((await stored(answer.id)).status).toBe('waiting');
      expect(await answers().changes(answer.id)).toEqual([]);

      const by = { ...BY_ADMIN, actorId: editor.id };
      expect(await changeAnswer(deps(), answer, action, by)).toEqual({ status: 'conflict' });
      // Moderators still see it, and the author can always take it back.
      const moderated = await changeAnswer(deps(), answer, action, BY_ADMIN);
      expect(moderated.status).toBe('changed');
      const now = await stored(answer.id);
      if (action === 'approve') {
        const own = { ...BY_ADMIN, actorId: answer.authorId };
        expect((await changeAnswer(deps(), now, 'withdraw', own)).status).toBe('changed');
      }
    },
  );

  it('says so if the page follows later, and the queue then does it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const question = await openQuestion();
    const answer = await reply(question, await signedIn());
    const { html: store } = deps();
    const failing = deps({
      html: Object.assign(Object.create(store) as typeof store, {
        put: () => Promise.reject(new Error('no answer')),
      }),
    });
    expect(await changeAnswer(failing, answer, 'hide', BY_ADMIN)).toMatchObject({
      status: 'changed',
      waiting: ['html/elm-park.html'],
    });
    // Nothing but the stored page still says that there was an answer.
    expect(await html(questionPath(question.id))).not.toContain(TEXT);
    expect(await html('/questions')).not.toContain(FLAG);
    await renderQueued(deps(), { early: true });
    expect(await seenAt(FLAG, question)).toEqual([]);
  });

  it('renders the page also if someone opens the question again at that moment', async () => {
    const question = await openQuestion();
    const author = await signedIn('new');
    const answer = await reply(question, author);
    await changeQuestion(deps(), question, 'close-duplicate', BY_ADMIN);
    // The reviewer read the answer while its question was closed.
    const before = await stored(answer.id);
    expect(before.question.status).toBe('closed');
    await changeQuestion(deps(), await storedQuestion(question.id), 'reopen', BY_ADMIN);
    expect((await changeAnswer(deps(), before, 'approve', BY_ADMIN)).status).toBe('changed');
    expect(await html('/elm-park')).toContain(FLAG);
  });
});

describe('withdrawing an answer', () => {
  it('takes it off the site, also after its question is closed', async () => {
    const question = await openQuestion();
    const author = await signedIn();
    const first = await reply(question, author);
    const response = await withdraw(first, author);
    expect(response.headers.get('location')).toBe(`/account/answers/${first.id}`);
    expect(await seenAt(TEXT, question)).toEqual([]);
    expect(await seenAt(FLAG, question)).toEqual([]);
    // A second press changes nothing, and the same answer can come again.
    expect((await withdraw(first, author)).status).toBe(303);
    const second = await reply(question, author);
    await changeQuestion(deps(), await storedQuestion(question.id), 'close-answered', BY_ADMIN);
    expect((await withdraw(second, author)).status).toBe(303);
    const page = await html(questionPath(question.id));
    expect(page).not.toContain(TEXT);
    expect(page).toContain('Its answer was removed later.');
  });

  it('is only for its author, with the token, and not after a moderator hid it', async () => {
    const question = await openQuestion();
    const author = await signedIn('new');
    const answer = await reply(question, author);
    const moderator = await signedIn('admin');
    expect((await withdraw(answer, moderator)).status).toBe(404);
    expect((await withdraw(answer, null)).status).toBe(401);
    expect((await withdraw(answer, { ...author, csrf: 'old' })).status).toBe(403);
    await decide(answer, 'reject', moderator);
    const late = await withdraw(answer, author);
    expect(late.status).toBe(409);
    expect(await late.text()).toContain('Someone else changed this answer');
    expect((await stored(answer.id)).status).toBe('rejected');
  });

  it('wins over an approval at the same moment', async () => {
    const question = await openQuestion();
    const author = await signedIn('new');
    const answer = await reply(question, author);
    const reviewer = await signedIn('trusted');
    vi.spyOn(D1AnswerRepository.prototype, 'change').mockImplementationOnce(async (...args) => {
      await decide(answer, 'approve', reviewer);
      return answers().change(...args);
    });
    expect((await withdraw(answer, author)).status).toBe(303);
    expect((await stored(answer.id)).status).toBe('withdrawn');
    expect(await seenAt(TEXT, question)).toEqual([]);
  });
});

describe('the answers of a question that changes', () => {
  it.each(['hide', 'withdraw'] as const)(
    'are gone with it, and keep their own state: %s',
    async (step) => {
      const question = await openQuestion();
      const author = await signedIn('trusted', { name: 'Zoe' });
      const newcomer = await signedIn('new');
      const answer = await reply(question, author);
      const waiting = await reply(question, newcomer, 'It was Bob.');
      expect(await seenAt(TEXT, question)).toEqual([questionPath(question.id)]);
      await changeQuestion(deps(), await storedQuestion(question.id), step, BY_ADMIN);
      for (const words of [TEXT, 'Zoe', FLAG, question.text])
        expect(await seenAt(words, question), words).toEqual([]);
      expect((await stored(answer.id)).status).toBe('published');
      expect(await answers().published(question.id)).toEqual([]);

      // Its author sees that nobody can read it, and nothing of the question.
      const own = await html(`/account/answers/${answer.id}`, { visitor: author });
      expect(own).toContain('The question isn’t on the site anymore');
      expect(own).toContain(TEXT);
      const pages = [own, await html('/account/answers', { visitor: author })];
      for (const page of pages) expect(page).not.toContain(question.text);

      // Nobody reviews an answer that nobody could see, and moderators find it at the question.
      const reviewer = await signedIn('trusted', { id: 'u-second' });
      expect(await html('/admin/review', { visitor: reviewer })).not.toContain('It was Bob.');
      expect(await html('/admin', { visitor: reviewer })).not.toContain('Review (');
      expect((await get(`/admin/answers/${waiting.id}`, { visitor: reviewer })).status).toBe(303);
      expect((await decide(waiting, 'approve', reviewer)).status).toBe(409);
      expect((await stored(waiting.id)).status).toBe('waiting');
      const moderator = await signedIn('moderator');
      const all = await html(`/admin/questions/${question.id}`, { visitor: moderator });
      expect(all).toContain(TEXT);
      expect(all).toContain('It was Bob.');

      if (step === 'withdraw') return;
      await changeQuestion(deps(), await storedQuestion(question.id), 'show', BY_ADMIN);
      expect(await seenAt(TEXT, question)).toEqual([questionPath(question.id)]);
      expect(await seenAt(FLAG, question)).toEqual(expect.arrayContaining(FLAGGED));
      expect(await html('/admin/review', { visitor: reviewer })).toContain('It was Bob.');
    },
  );

  it('stay with it when an edit closes it, and the flag goes', async () => {
    const question = await openQuestion();
    await reply(question, await signedIn());
    await publish('Ann dug the pond.', [question.id]);
    expect(await storedQuestion(question.id)).toMatchObject({ status: 'closed' });
    const page = await html(questionPath(question.id));
    expect(page).toContain(TEXT);
    expect(page).toContain('The edit that answered it');
    expect(page).not.toContain('/account/answers/new');
    expect(await seenAt(FLAG, question)).toEqual([]);
  });

  it('allow to close it without an edit, for a reason that fits them', async () => {
    const question = await openQuestion();
    const reviewer = await signedIn('trusted');
    const close = async (action: string) => {
      const { version } = await storedQuestion(question.id);
      return postForm(
        `/admin/questions/${question.id}`,
        { action, reason: '', version: String(version) },
        { visitor: reviewer },
      );
    };
    // Without an answer it isn't answered, and with one it isn't unanswerable.
    expect((await close('close-answered')).status).toBe(409);
    await reply(question, reviewer);
    expect((await close('close-unanswerable')).status).toBe(409);
    expect((await close('close-answered')).status).toBe(303);
    expect(await storedQuestion(question.id)).toMatchObject({
      status: 'closed',
      closedAs: 'answered',
    });
    expect(await count('question_edits')).toBe(0);
    const page = await html(questionPath(question.id));
    expect(page).toContain('because it has an answer and the page needs no edit');
    expect(page).toContain(TEXT);
    expect(await seenAt(FLAG, question)).toEqual([]);
    // Opened again, it is back on the list of work.
    await close('reopen');
    expect(await seenAt(FLAG, question)).toEqual(expect.arrayContaining(FLAGGED));
  });

  it('decide in the transaction whether a reason to close still fits', async () => {
    const question = await openQuestion();
    const visitor = await signedIn('moderator');
    // The editor saw no answer. One comes before the decision.
    const answer = await reply(question, visitor);
    expect(await changeQuestion(deps(), question, 'close-unanswerable', BY_ADMIN)).toEqual({
      status: 'conflict',
    });
    // The editor saw the answer. It's hidden before the decision.
    const flagged = await storedQuestion(question.id);
    await decide(answer, 'hide', visitor);
    expect(await changeQuestion(deps(), flagged, 'close-answered', BY_ADMIN)).toEqual({
      status: 'conflict',
    });
    expect((await storedQuestion(question.id)).status).toBe('open');
    expect(await waitingKeys()).toEqual([]);
  });
});

describe('the page of a question', () => {
  it('has the flag only with the answers that it shows', async () => {
    const question = await openQuestion();
    const answer = await reply(question, await signedIn());
    // Someone hides the answer after the question was read, and before the answers are.
    justBefore('published', () => changeAnswer(deps(), answer, 'hide', BY_ADMIN));
    const page = await html(questionPath(question.id));
    expect(page).not.toContain(TEXT);
    expect(page).not.toContain(FLAG);
  });

  it('has the new display name of an author at once, and no other page needs it', async () => {
    const question = await openQuestion();
    const zoe = await signedIn('trusted', { name: 'Zoe' });
    await reply(question, zoe);
    const edited = `/edit/elm-park?question=${question.id}`;
    expect(await html(questionPath(question.id))).toContain('Zoe');
    expect(await html(edited, { visitor: zoe })).toContain('Zoe');
    const wiki = await html('/elm-park');
    const form = { display_name: 'Quinn' };
    expect((await postForm('/account/name', form, { visitor: zoe })).status).toBe(303);
    for (const page of [
      await html(questionPath(question.id)),
      await html(edited, { visitor: zoe }),
    ]) {
      expect(page).toContain('Quinn');
      expect(page).not.toContain('Zoe');
    }
    expect(wiki).not.toContain('Zoe');
    expect(await html('/elm-park')).toBe(wiki);
    expect(await waitingKeys()).toEqual([]);
  });
});

describe('the list of work for editors', () => {
  it('has the open questions with an answer that readers can see, and their number', async () => {
    const flagged = await openQuestion('One?');
    const waiting = await openQuestion('Two?');
    await openQuestion('Three?');
    const trusted = await signedIn();
    await reply(flagged, trusted);
    await reply(waiting, await signedIn('new'));
    const list = await html('/questions?show=answered');
    expect(list).toContain('One?');
    expect(list).not.toContain('Two?');
    expect(list).not.toContain('Three?');
    expect(await html('/questions?show=answered&type=source')).toContain('No open questions match');
    // Trusted editors have the overview for this, although they only review.
    const overview = await html('/admin', { visitor: trusted });
    expect(overview).toMatch(
      /href="\/questions\?show=answered">Answers to add<\/a>\s*<span class="count">1 waiting</,
    );
    expect(await html('/account', { visitor: trusted })).toContain(
      'One answered question needs an edit',
    );
  });

  it('shows the answers next to the box of their question in the editor', async () => {
    const question = await openQuestion();
    const visitor = await signedIn('trusted', { name: 'Zoe' });
    await reply(question, visitor);
    await reply(question, await signedIn('new'), 'It was Bob.');
    const path = `/edit/elm-park?question=${question.id}`;
    const page = await html(path, { visitor });
    const box = page.slice(page.indexOf(`name="answers_${question.id}"`));
    expect(box).toContain(TEXT);
    expect(box).toContain('Zoe');
    expect(box).toContain(FLAG);
    expect(page).not.toContain('It was Bob.');
    // They stay there after a preview.
    const preview = await postForm(
      '/edit/elm-park',
      { ...PARK, body: 'New.', action: 'preview', [`answers_${question.id}`]: '1' },
      { visitor },
    );
    expect(await preview.text()).toContain(TEXT);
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

  it('keeps the words of an answer, and allows only the steps that the code has', async () => {
    const question = await openQuestion();
    const answer = await reply(question, await signedIn());
    await refuses('DELETE FROM question_answers');
    for (const column of ['id', 'author_id', 'text', 'question_id', 'created_at'])
      await refuses(`UPDATE question_answers SET ${column} = ${column}`);
    const set = (status: string) => refuses('UPDATE question_answers SET status = ?', status);
    for (const status of ['waiting', 'rejected']) await set(status);
    await changeAnswer(deps(), answer, 'withdraw', { ...BY_ADMIN, actorId: answer.authorId });
    for (const status of ['waiting', 'published', 'hidden', 'rejected']) await set(status);
  });

  it('raises the site version with every change that readers can see', async () => {
    const question = await openQuestion();
    const [author, newcomer] = [await signedIn(), await signedIn('new')];
    const { repo } = deps();
    let last = await repo.siteVersion();
    const rises = async () => {
      const before = last;
      last = await repo.siteVersion();
      return last > before;
    };
    const answer = await reply(question, author);
    expect(await rises()).toBe(true);
    const waiting = await reply(question, newcomer);
    expect(await rises()).toBe(false);
    await changeAnswer(deps(), waiting, 'reject', BY_ADMIN);
    expect(await rises()).toBe(false);
    await changeAnswer(deps(), answer, 'hide', BY_ADMIN);
    expect(await rises()).toBe(true);
    await changeAnswer(deps(), await stored(answer.id), 'show', BY_ADMIN);
    expect(await rises()).toBe(true);
  });
});
