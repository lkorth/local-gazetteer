import type {
  GazetteerConfig,
  PageLink,
  Question,
  QuestionFormFields,
  TrustLevel,
} from '@local-gazetteer/core';
import {
  ALL_HTML_TAG,
  QUESTIONS_PATH,
  QUESTION_TYPES,
  canDecideFrom,
  canModerateQuestions,
  canReviewQuestion,
  checkQuestionAction,
  checkQuestionForm,
  currentArea,
  isPublicQuestion,
  isQuestionAction,
  isQuestionId,
  isValidSlug,
  isValidStorageSlug,
  linkedEntries,
  mayDecideQuestion,
  pageSections,
  questionActions,
  questionLimit,
  questionPath,
  routesFor,
  splitFrontmatter,
  waitInWords,
} from '@local-gazetteer/core';
import type { SentQuestionDecision } from '@local-gazetteer/render';
import {
  ALL_QUESTIONS_PATH,
  NEW_QUESTION_PATH,
  OWN_QUESTIONS_PATH,
  REVIEW_PATH,
  askPath,
  html,
  moderatedQuestionPath,
  ownQuestionPath,
  questionListPath,
  renderAskQuestion,
  renderMessage,
  renderModeratedQuestion,
  renderModeratedQuestions,
  renderOwnQuestion,
  renderOwnQuestions,
  renderQuestion,
  renderQuestions,
  renderUnsavedQuestionDecision,
  signInPath,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import type { Session } from './accounts.js';
import { D1AccountRepository, mayReview } from './accounts.js';
import { field } from './auth-routes.js';
import { D1PageRepository } from './d1-repository.js';
import { createPublishDeps, loadAssets } from './deps.js';
import { edgeCache } from './edit-routes.js';
import type { QuestionFilter } from './question-repository.js';
import { D1QuestionRepository } from './question-repository.js';
import { askQuestion, changeQuestion } from './questions.js';
import type { Slot } from './rate-limiter.js';
import { D1RateLimiter } from './rate-limiter.js';
import { BROWSER_CACHE_CONTROL } from './serve.js';
import type { AppCtx, AppEnv } from './session.js';
import { appContext, csrfMatches, page, redirectToSignIn, requestRegion } from './session.js';
import { D1VocabularyRepository } from './vocabulary-repository.js';

const QUESTIONS_PER_PAGE = 30;

/** How long the edge keeps a list or a question while nothing on the site changes. */
const EDGE_SECONDS = 60;

/** The questions on pages (decision 0027): for readers, for the people who ask, and for reviewers. */
export function registerQuestionRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  registerPublicPages(app, config);
  registerOwnQuestions(app, config);
  registerModeration(app, config);
}

// For readers

/**
 * The list and the page of a question come from the database, because stored pages for every filter
 * would make each question render many of them. They never read cookies.
 */
function registerPublicPages(app: Hono<AppEnv>, config: GazetteerConfig): void {
  app.get(QUESTIONS_PATH, async (c) => {
    const { searchParams } = new URL(c.req.url);
    const slug = searchParams.get('about');
    if (slug && !isValidStorageSlug(slug)) return c.notFound();
    const asked = {
      type: QUESTION_TYPES.find((type) => type === searchParams.get('type')),
      area: valid(searchParams.get('area'), isValidSlug),
      about: slug ?? '',
      page: pageNumber(searchParams.get('page')),
    };
    const path = questionListPath(
      { ...(asked.type && { type: asked.type }), ...(asked.area && { area: asked.area }) },
      { page: asked.page, about: asked.about },
    );
    return cachedPage(c, config, path, async () => {
      const vocabulary = await new D1VocabularyRepository(c.env.DB).load();
      const questions = new D1QuestionRepository(c.env.DB);
      // An area that the site does not know is ignored, and a retired one leads to its replacement.
      const area = currentArea(vocabulary, asked.area)?.slug;
      const about = asked.about ? await questions.pageToAskAbout(asked.about) : null;
      if (asked.about && !about) return null;
      const filter = about
        ? {}
        : { ...(asked.type && { type: asked.type }), ...(area !== undefined && { area }) };
      const { rows, ...window } = await onePage(asked.page, (limits) =>
        questions.listOpen(
          about ? { pageSlug: about.slug } : (filter satisfies QuestionFilter),
          limits,
        ),
      );
      const ctx = { config, assets: await loadAssets(c.env), vocabulary };
      const body = renderQuestions(ctx, {
        questions: rows,
        filter,
        ...window,
        ...(about && { about }),
      });
      // Anyone can make up areas and page numbers without end, so the edge does not keep those.
      const isMadeUp =
        (asked.area !== undefined && area === undefined) || (asked.page > 1 && !rows.length);
      return { body, forEdge: !isMadeUp };
    });
  });

  app.get(`${QUESTIONS_PATH}/:id`, async (c) => {
    const id = c.req.param('id');
    if (!isQuestionId(id)) return c.notFound();
    return cachedPage(c, config, questionPath(id), async () => {
      const questions = new D1QuestionRepository(c.env.DB);
      const [question, answers, vocabulary] = await Promise.all([
        questions.findPublic(id),
        questions.answersTo(id),
        new D1VocabularyRepository(c.env.DB).load(),
      ]);
      if (!question) return null;
      const ctx = { config, assets: await loadAssets(c.env), vocabulary };
      return { body: renderQuestion(ctx, question, answers), forEdge: true };
    });
  });
}

/**
 * Answers from the edge if it has the page of this state of the site. The key holds the site version
 * (decision 0016), which every change of a question raises. So once a question is hidden, no copy
 * from before can come back, in any data center and for any filter, and there is nothing to purge.
 * The version is read before the data: a copy can be newer than its key says, but never older.
 *
 * `render` returns null for a page that is not there. No cache keeps that answer. The edge keeps the
 * others only with `forEdge`.
 */
async function cachedPage(
  c: AppCtx,
  config: GazetteerConfig,
  path: string,
  render: () => Promise<{ body: string; forEdge: boolean } | null>,
): Promise<Response> {
  const version = await new D1PageRepository(c.env.DB).siteVersion();
  const key = new URL(path, config.site.origin);
  key.searchParams.set('version', String(version));
  const cache = edgeCache();
  // The browser asks each time. It keeps no list with filters, because the service worker would
  // store that under the address of the whole list (decision 0014).
  const forBrowser = path.includes('?') ? 'no-store' : BROWSER_CACHE_CONTROL;
  const cached = await cache?.match(key.toString());
  if (cached) return c.html(await cached.text(), 200, { 'cache-control': forBrowser });
  const rendered = await render();
  if (!rendered) return c.notFound() as Promise<Response>;
  const { body, forEdge } = rendered;
  const stored = new Response(body, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': `public, max-age=${EDGE_SECONDS}`,
      'cache-tag': ALL_HTML_TAG,
    },
  });
  if (cache && forEdge) c.executionCtx.waitUntil(cache.put(key.toString(), stored));
  return c.html(body, 200, { 'cache-control': forBrowser });
}

const valid = (value: string | null, test: (value: string) => boolean) =>
  value !== null && test(value) ? value : undefined;

const pageNumber = (value: string | null | undefined) =>
  value && /^[1-9]\d{0,5}$/.test(value) ? Number(value) : 1;

/** One page of a list, and whether another one follows. */
async function onePage(
  number: number,
  load: (window: { limit: number; offset: number }) => Promise<Question[]>,
): Promise<{ rows: Question[]; page: number; hasNext: boolean }> {
  // One more than fits, to know if another page follows.
  const rows = await load({
    limit: QUESTIONS_PER_PAGE + 1,
    offset: (number - 1) * QUESTIONS_PER_PAGE,
  });
  return {
    rows: rows.slice(0, QUESTIONS_PER_PAGE),
    page: number,
    hasNext: rows.length > QUESTIONS_PER_PAGE,
  };
}

// For the person who asks

function registerOwnQuestions(app: Hono<AppEnv>, config: GazetteerConfig): void {
  app.get(OWN_QUESTIONS_PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    const questions = new D1QuestionRepository(c.env.DB);
    const { rows, ...window } = await onePage(pageNumber(c.req.query('page')), (limits) =>
      questions.latest(limits, session.account.id),
    );
    return page(c, renderOwnQuestions(await appContext(c, config), { questions: rows, ...window }));
  });

  app.get(NEW_QUESTION_PATH, async (c) => {
    const slug = c.req.query('page') ?? '';
    if (!isValidStorageSlug(slug)) return c.notFound();
    if (!c.get('session')) return redirectToSignIn(c, askPath(slug));
    const about = await new D1QuestionRepository(c.env.DB).pageToAskAbout(slug);
    return about ? askPage(c, config, about) : c.notFound();
  });

  app.post(NEW_QUESTION_PATH, (c) => ask(c, config));

  app.get(`${OWN_QUESTIONS_PATH}/:id`, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    const question = await findOwn(c, session, c.req.param('id'));
    return question ? ownQuestion(c, config, question) : c.notFound();
  });

  // The address of the form below, for example after a reload of its answer.
  app.get(`${OWN_QUESTIONS_PATH}/:id/withdraw`, (c) => {
    const id = c.req.param('id');
    return isQuestionId(id) ? c.redirect(ownQuestionPath(id), 303) : c.notFound();
  });

  app.post(`${OWN_QUESTIONS_PATH}/:id/withdraw`, (c) => withdraw(c, config, c.req.param('id')));
}

type FormStatus = 200 | 401 | 403 | 422 | 429 | 503;

/** The form for a new question. After a problem, `sent` has what was typed. */
async function askPage(
  c: AppCtx,
  config: GazetteerConfig,
  about: PageLink,
  sent?: { fields: QuestionFormFields; errors: string[] },
  status: FormStatus = 200,
) {
  const sections = await sectionsOf(c, config, about.slug);
  return page(
    c,
    renderAskQuestion(await appContext(c, config), { page: about, sections, ...sent }),
    status,
  );
}

/** The headings of the page as it is now. */
async function sectionsOf(c: AppCtx, config: GazetteerConfig, slug: string): Promise<string[]> {
  const repo = new D1PageRepository(c.env.DB);
  const current = await repo.getPage(slug);
  const revision = current && (await repo.getRevision(current.currentRevisionId));
  if (!revision) return [];
  const vocabulary = await new D1VocabularyRepository(c.env.DB).load();
  const body = splitFrontmatter(revision.source)?.body ?? revision.source;
  return pageSections(body, linkedEntries(routesFor(config), vocabulary));
}

/**
 * The form with what someone sent, for a question that never got as far as `ask`. Null if there is
 * no page that the question could be about.
 */
export async function questionAgain(c: AppCtx, config: GazetteerConfig, error: string) {
  const { slug, fields } = sentQuestion(await c.req.parseBody());
  if (!isValidStorageSlug(slug)) return null;
  const about = await new D1QuestionRepository(c.env.DB).pageToAskAbout(slug);
  return about && askPage(c, config, about, { fields, errors: [error] }, 403);
}

const sentQuestion = (form: Record<string, unknown>) => ({
  slug: field(form.page),
  fields: { text: field(form.text), type: field(form.type), section: field(form.section) },
});

async function ask(c: AppCtx, config: GazetteerConfig) {
  const form = await c.req.parseBody();
  const { slug, fields } = sentQuestion(form);
  if (!isValidStorageSlug(slug)) return c.notFound();
  const questions = new D1QuestionRepository(c.env.DB);
  const about = await questions.pageToAskAbout(slug);
  if (!about) return pageIsGone(c, config);
  const failed = (status: FormStatus, ...errors: string[]) =>
    askPage(c, config, about, { fields, errors }, status);

  const session = c.get('session');
  if (!session)
    return failed(
      401,
      'You’re signed out. Your question is still here. Sign in from another tab or window, then come back. Press “Ask this question” to refresh this form, then press it again to send your question.',
    );
  if (!csrfMatches(session, form.csrf))
    return failed(
      403,
      'Your session changed while you were writing. Check your question, then send it again.',
    );
  const checked = checkQuestionForm(fields, await sectionsOf(c, config, slug));
  if (!checked.ok) return failed(422, ...checked.errors);

  const { account } = session;
  const limiter = new D1RateLimiter(c.env.DB);
  const rule = questionLimit(account.trustLevel);
  let slot: Slot | null = null;
  try {
    slot = await limiter.take(`question:${account.id}`, rule, new Date());
  } catch (error) {
    // As for an edit: one question too many does less harm than losing one.
    console.error('the question rate limit failed, so the question goes on', error);
  }
  if (slot?.allowed === false) {
    c.header('retry-after', String(slot.retryAfter));
    return failed(
      429,
      `You asked ${rule.requests} questions today, and that’s the limit. Try again in ${waitInWords(slot.retryAfter)}.`,
    );
  }
  // An error can come after the question was stored, so then the slot stays taken.
  const standing = await new D1AccountRepository(c.env.DB).standing(account);
  const result = await askQuestion(await publishDeps(c, config), slug, checked.details, standing);
  if (result.status !== 'stored' && slot) await limiter.release(slot);
  if (result.status === 'no-page') return pageIsGone(c, config);
  if (result.status === 'refused')
    return failed(403, 'Your account can’t ask questions right now.');
  return result.status === 'stored' && result.waiting.length
    ? followsLater(c, config, 'Your question is saved', toOwnQuestion(result.id))
    : c.redirect(ownQuestionPath(result.id), 303);
}

/** Someone took the entry that the page describes out of use while the form was open. */
async function pageIsGone(c: AppCtx, config: GazetteerConfig) {
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title: 'Your question isn’t saved',
      path: c.req.path,
      paragraphs: ['The page that you asked about is no longer on this site.'],
    }),
    404,
  );
}

/** The change is saved, but the stored page of the question could not be updated yet. */
async function followsLater(
  c: AppCtx,
  config: GazetteerConfig,
  title: string,
  next: { path: string; label: string },
) {
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title,
      path: c.req.path,
      paragraphs: [
        'The page still shows the old version. The site updates it automatically, usually within an hour.',
        html`<a href="${next.path}">${next.label}</a>`,
      ],
    }),
  );
}

const toOwnQuestion = (id: string) => ({ path: ownQuestionPath(id), label: 'Go to your question' });

async function findOwn(c: AppCtx, session: Session, id: string): Promise<Question | null> {
  const question = isQuestionId(id) ? await new D1QuestionRepository(c.env.DB).find(id) : null;
  return question?.authorId === session.account.id ? question : null;
}

async function ownQuestion(
  c: AppCtx,
  config: GazetteerConfig,
  question: Question,
  errors: string[] = [],
  status: 200 | 403 | 409 = 200,
) {
  const answers = isPublicQuestion(question)
    ? await new D1QuestionRepository(c.env.DB).answersTo(question.id)
    : [];
  const ctx = await appContext(c, config);
  return page(c, renderOwnQuestion(ctx, question, answers, errors), status);
}

/** Takes a question back for the person who asked it, as long as nobody closed or hid it. */
async function withdraw(c: AppCtx, config: GazetteerConfig, id: string) {
  const session = c.get('session');
  const form = await c.req.parseBody();
  if (!isQuestionId(id)) return c.notFound();
  const done = ownQuestionPath(id);
  if (!session) return notWithdrawn(c, config, done);
  const question = await findOwn(c, session, id);
  if (!question) return c.notFound();
  if (question.status === 'withdrawn') return c.redirect(done, 303);
  if (!csrfMatches(session, form.csrf))
    return ownQuestion(
      c,
      config,
      question,
      ['Your session changed, so your question isn’t withdrawn yet. Try again.'],
      403,
    );
  const deps = await publishDeps(c, config);
  const by = { actorId: session.account.id, reason: '', region: requestRegion(c) };
  let outcome = await changeQuestion(deps, question, 'withdraw', by);
  if (outcome.status === 'conflict') {
    // A reviewer can have approved it in the meantime. The author still wants it gone.
    const now = await findOwn(c, session, id);
    if (now) outcome = await changeQuestion(deps, now, 'withdraw', by);
  }
  // An admin suspended the account during this request.
  if (outcome.status === 'refused') return notWithdrawn(c, config, done);
  if (outcome.status === 'conflict') {
    const now = await findOwn(c, session, id);
    if (!now || now.status === 'withdrawn') return c.redirect(done, 303);
    const error = 'Someone else changed this question, so it isn’t withdrawn. Look at it again.';
    return ownQuestion(c, config, now, [error], 409);
  }
  return 'waiting' in outcome && outcome.waiting.length
    ? followsLater(c, config, 'Your question is withdrawn', toOwnQuestion(id))
    : c.redirect(done, 303);
}

/** For someone who was signed out before they sent the form. */
async function notWithdrawn(c: AppCtx, config: GazetteerConfig, next: string) {
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title: 'You’re signed out',
      path: c.req.path,
      paragraphs: [
        'Your question isn’t withdrawn.',
        html`<a href="${signInPath(next)}">Sign in</a>, and then withdraw it again.`,
      ],
    }),
    401,
  );
}

// For reviewers, moderators and admins

function registerModeration(app: Hono<AppEnv>, config: GazetteerConfig): void {
  app.get(ALL_QUESTIONS_PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    if (!canModerateQuestions(session.account.trustLevel)) return notAllowed(c, config);
    const questions = new D1QuestionRepository(c.env.DB);
    const { rows, ...window } = await onePage(pageNumber(c.req.query('page')), (limits) =>
      questions.latest(limits),
    );
    return page(
      c,
      renderModeratedQuestions(await appContext(c, config), { questions: rows, ...window }),
    );
  });

  app.get(`${ALL_QUESTIONS_PATH}/:id`, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    if (!mayReview(session.account)) return notAllowed(c, config);
    return moderatedQuestion(c, config, session.account.trustLevel, c.req.param('id'));
  });

  app.post(`${ALL_QUESTIONS_PATH}/:id`, (c) => decide(c, config, c.req.param('id')));
}

async function decide(c: AppCtx, config: GazetteerConfig, id: string) {
  const session = c.get('session');
  const body = await c.req.parseBody();
  const action = field(body.action);
  const sent = { action, reason: field(body.reason), version: field(body.version) };
  if (!isQuestionId(id) || !isQuestionAction(action)) return c.notFound();
  // Someone who is signed out gets back only what the form held, and nothing about the question.
  if (!session)
    return page(
      c,
      renderUnsavedQuestionDecision(await appContext(c, config), {
        id,
        ...sent,
        action,
        errors: [
          'You’re signed out, so nothing was saved. Sign in from another tab or window, then come back. Press the button to refresh this form, then press it again to save your decision.',
        ],
      }),
      401,
    );
  const { account } = session;
  if (!mayReview(account) || !mayDecideQuestion(account.trustLevel, action))
    return notAllowed(c, config);
  const show = (status: 403 | 409 | 422, ...errors: string[]) =>
    moderatedQuestion(c, config, account.trustLevel, id, { ...sent, action, errors }, status);
  if (!csrfMatches(session, body.csrf))
    return show(403, 'Your session changed, so nothing was saved. Send it again.');
  const question = await findQuestion(c, id);
  if (!question) return c.notFound();
  const conflict = () =>
    show(409, 'Someone else changed this question, so nothing was saved. Look at it again.');
  if (sent.version !== String(question.version) || !canDecideFrom(action, question.status))
    return conflict();
  const { reason, errors } = checkQuestionAction(action, sent.reason);
  if (errors.length) return show(422, ...errors);

  const outcome = await changeQuestion(await publishDeps(c, config), question, action, {
    actorId: account.id,
    reason,
    region: requestRegion(c),
  });
  if (outcome.status === 'refused') return notAllowed(c, config, { withMenu: false });
  if (outcome.status === 'conflict') return conflict();
  const isReview = action === 'approve' || action === 'reject';
  const next = isReview
    ? { path: REVIEW_PATH, label: BACK_TO_QUEUE }
    : { path: moderatedQuestionPath(id), label: 'Back to this question' };
  return 'waiting' in outcome && outcome.waiting.length
    ? followsLater(c, config, 'Your decision is saved', next)
    : c.redirect(next.path, 303);
}

/** The page where people decide about one question. */
async function moderatedQuestion(
  c: AppCtx,
  config: GazetteerConfig,
  level: TrustLevel,
  id: string,
  sent?: SentQuestionDecision,
  status: 200 | 403 | 409 | 422 = 200,
) {
  const question = await findQuestion(c, id);
  if (!question) return c.notFound();
  // Someone who only reviews has nothing to do with a question that readers can't see any more.
  if (!canReviewQuestion(level, question.status))
    return sent
      ? page(c, await alreadyDecided(c, config), status === 200 ? 409 : status)
      : c.redirect(REVIEW_PATH, 303);
  const questions = new D1QuestionRepository(c.env.DB);
  const [answers, changes] = await Promise.all([questions.answersTo(id), questions.changes(id)]);
  const view = {
    question,
    actions: questionActions(level, question.status),
    answers,
    // The form tells moderators that only they see the reason.
    changes: canModerateQuestions(level) ? changes : changes.map((c) => ({ ...c, reason: '' })),
    ...(sent ? { sent } : {}),
  };
  return page(c, renderModeratedQuestion(await appContext(c, config), view), status);
}

async function findQuestion(c: AppCtx, id: string): Promise<Question | null> {
  return isQuestionId(id) ? new D1QuestionRepository(c.env.DB).find(id) : null;
}

const publishDeps = (c: AppCtx, config: GazetteerConfig) =>
  createPublishDeps(c.env, config, { origin: config.site.origin, cache: edgeCache() });

const BACK_TO_QUEUE = 'Back to the review queue';

async function alreadyDecided(c: AppCtx, config: GazetteerConfig) {
  return renderMessage(await appContext(c, config), {
    title: 'Someone else decided first',
    path: c.req.path,
    paragraphs: [
      'Readers can’t see this question any more, so your decision didn’t change anything.',
      html`<a href="${REVIEW_PATH}">${BACK_TO_QUEUE}</a>`,
    ],
  });
}

async function notAllowed(c: AppCtx, config: GazetteerConfig, options?: { withMenu: boolean }) {
  return page(
    c,
    renderMessage(await appContext(c, config, options), {
      title: 'Your account can’t do this',
      path: c.req.path,
      paragraphs: [
        'Trusted editors review questions and close them without an answer. Only moderators and admins hide questions or show them again.',
      ],
    }),
    403,
  );
}
