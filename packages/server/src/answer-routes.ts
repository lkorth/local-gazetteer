import type {
  AnswerToQuestion,
  GazetteerConfig,
  Question,
  TrustLevel,
} from '@local-gazetteer/core';
import {
  answerActions,
  answerLimit,
  canDecideAnswerFrom,
  canModerateQuestions,
  canReviewAnswer,
  checkAnswer,
  checkAnswerAction,
  isAnswerAction,
  isQuestionId,
  mayDecideAnswer,
  questionPath,
  waitInWords,
} from '@local-gazetteer/core';
import type { SentAnswerDecision } from '@local-gazetteer/render';
import {
  ANSWERS_ADMIN_PATH,
  NEW_ANSWER_PATH,
  OWN_ANSWERS_PATH,
  REVIEW_PATH,
  answerFormPath,
  editToAnswerPath,
  html,
  moderatedAnswerPath,
  ownAnswerPath,
  renderAnswerForm,
  renderLostText,
  renderModeratedAnswer,
  renderOwnAnswer,
  renderOwnAnswers,
  renderUnsavedAnswerDecision,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import type { Session } from './accounts.js';
import { D1AccountRepository, mayReview } from './accounts.js';
import { D1AnswerRepository } from './answer-repository.js';
import { answerQuestion, changeAnswer } from './answers.js';
import { field } from './auth-routes.js';
import { D1QuestionRepository } from './question-repository.js';
import {
  BACK_TO_QUEUE,
  alreadyDecided,
  followsLater,
  notAllowed,
  notWithdrawn,
  onePage,
  pageNumber,
  publishDeps,
} from './question-route-helpers.js';
import type { Slot } from './rate-limiter.js';
import { D1RateLimiter } from './rate-limiter.js';
import type { AppCtx, AppEnv } from './session.js';
import { appContext, csrfMatches, page, redirectToSignIn, requestRegion } from './session.js';

/**
 * Answers in plain words (decision 0027): for the people who write them, and for reviewers. Readers
 * see them on the page of the question, in `question-routes.ts`.
 */
export function registerAnswerRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  registerOwnAnswers(app, config);
  registerModeration(app, config);
}

// For the person who answers

function registerOwnAnswers(app: Hono<AppEnv>, config: GazetteerConfig): void {
  app.get(OWN_ANSWERS_PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    const answers = new D1AnswerRepository(c.env.DB);
    const { rows, ...window } = await onePage(pageNumber(c.req.query('page')), (limits) =>
      answers.latest(limits, session.account.id),
    );
    return page(c, renderOwnAnswers(await appContext(c, config), { answers: rows, ...window }));
  });

  app.get(NEW_ANSWER_PATH, async (c) => {
    const id = c.req.query('question') ?? '';
    if (!isQuestionId(id)) return c.notFound();
    if (!c.get('session')) return redirectToSignIn(c, answerFormPath({ id }));
    const question = await new D1QuestionRepository(c.env.DB).findPublic(id);
    if (!question) return c.notFound();
    // Its page says why it takes no more answers.
    if (question.status !== 'open') return c.redirect(questionPath(id), 303);
    return page(c, renderAnswerForm(await appContext(c, config), { question }));
  });

  app.post(NEW_ANSWER_PATH, (c) => answer(c, config));

  app.get(`${OWN_ANSWERS_PATH}/:id`, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    const own = await findOwn(c, session, c.req.param('id'));
    return own ? page(c, renderOwnAnswer(await appContext(c, config), own)) : c.notFound();
  });

  // The address of the form below, for example after a reload of its answer.
  app.get(`${OWN_ANSWERS_PATH}/:id/withdraw`, (c) => {
    const id = c.req.param('id');
    return isQuestionId(id) ? c.redirect(ownAnswerPath(id), 303) : c.notFound();
  });

  app.post(`${OWN_ANSWERS_PATH}/:id/withdraw`, (c) => withdraw(c, config, c.req.param('id')));
}

/**
 * The form with what someone sent, for an answer that never got as far as `answer`. Null if the
 * question takes no answers.
 */
export async function answerAgain(c: AppCtx, config: GazetteerConfig, error: string) {
  const form = await c.req.parseBody();
  const id = field(form.question);
  const question = isQuestionId(id)
    ? await new D1QuestionRepository(c.env.DB).findPublic(id)
    : null;
  if (question?.status !== 'open') return null;
  const view = { question, text: field(form.text), errors: [error] };
  return page(c, renderAnswerForm(await appContext(c, config), view), 403);
}

async function answer(c: AppCtx, config: GazetteerConfig) {
  const form = await c.req.parseBody();
  const id = field(form.question);
  const text = field(form.text);
  if (!isQuestionId(id)) return c.notFound();
  const questions = new D1QuestionRepository(c.env.DB);
  const question = await questions.findPublic(id);
  const failed = async (status: 401 | 403 | 422 | 429, error: string) =>
    question?.status === 'open'
      ? page(
          c,
          renderAnswerForm(await appContext(c, config), { question, text, errors: [error] }),
          status,
        )
      : notTaken(c, config, question, text);

  const session = c.get('session');
  if (!session)
    return failed(
      401,
      'You’re signed out. Your answer is still here. Sign in from another tab or window, then come back. Press “Post your answer” to refresh this form, then press it again to post your answer.',
    );
  if (!csrfMatches(session, form.csrf))
    return failed(
      403,
      'Your session changed while you were writing. Check your answer, then post it again.',
    );
  const checked = checkAnswer(text);
  if (!checked.ok) return failed(422, checked.errors.join(' '));

  const { account } = session;
  const limiter = new D1RateLimiter(c.env.DB);
  const rule = answerLimit(account.trustLevel);
  let slot: Slot | null = null;
  try {
    slot = await limiter.take(`answer:${account.id}`, rule, new Date());
  } catch (error) {
    // As for an edit: one answer too many does less harm than losing one.
    console.error('the answer rate limit failed, so the answer goes on', error);
  }
  if (slot?.allowed === false) {
    // Otherwise the answer is that the question takes no answers, and waiting changes nothing.
    if (question?.status === 'open') c.header('retry-after', String(slot.retryAfter));
    return failed(
      429,
      `You’ve reached your limit of ${rule.requests} answers a day. Try again in ${waitInWords(slot.retryAfter)}.`,
    );
  }
  // A question that takes no answers now can still have this one, from a form that was sent before.
  // So the transaction looks for it, and this needs only the page of the question.
  const found = question ?? (await questions.find(id));
  if (!found) {
    if (slot) await limiter.release(slot);
    return notTaken(c, config, null, text);
  }
  // An error can come after the answer was stored, so then the slot stays taken.
  const standing = await new D1AccountRepository(c.env.DB).standing(account);
  const result = await answerQuestion(await publishDeps(c, config), found, checked.text, standing);
  if (result.status !== 'stored' && slot) await limiter.release(slot);
  if (result.status === 'not-open')
    return notTaken(c, config, await questions.findPublic(id), text);
  if (result.status === 'refused')
    return failed(403, 'Your account can’t answer questions right now.');
  return result.status === 'stored' && result.waiting.length
    ? followsLater(c, config, 'Your answer is saved', toOwnAnswer(result.id))
    : c.redirect(ownAnswerPath(result.id), 303);
}

/**
 * Someone closed the question or took it off the site while the form was open. Nothing says which
 * one it was if the question isn't public.
 */
async function notTaken(
  c: AppCtx,
  config: GazetteerConfig,
  question: Question | null,
  text: string,
) {
  return page(
    c,
    renderLostText(await appContext(c, config), {
      title: 'Your answer isn’t saved',
      path: c.req.path,
      paragraphs: question
        ? [
            'Someone closed this question, so it doesn’t take answers anymore.',
            html`If the page needs what you wrote, you can <a href="${editToAnswerPath(question)}">edit the page</a> and add it. Or <a href="${questionPath(question.id)}">go to the question</a>.`,
          ]
        : ['This question isn’t on the site anymore.'],
      text,
    }),
    409,
  );
}

const toOwnAnswer = (id: string) => ({ path: ownAnswerPath(id), label: 'Go to your answer' });

async function findOwn(c: AppCtx, session: Session, id: string): Promise<AnswerToQuestion | null> {
  const found = await findAnswer(c, id);
  return found?.authorId === session.account.id ? found : null;
}

/** Takes an answer back for the person who wrote it, also after its question is closed. */
async function withdraw(c: AppCtx, config: GazetteerConfig, id: string) {
  const session = c.get('session');
  const form = await c.req.parseBody();
  if (!isQuestionId(id)) return c.notFound();
  const done = ownAnswerPath(id);
  if (!session) return notWithdrawn(c, config, done, 'answer');
  const own = await findOwn(c, session, id);
  if (!own) return c.notFound();
  if (own.status === 'withdrawn') return c.redirect(done, 303);
  const show = async (now: AnswerToQuestion, status: 403 | 409, error: string) =>
    page(c, renderOwnAnswer(await appContext(c, config), now, [error]), status);
  if (!csrfMatches(session, form.csrf))
    return show(own, 403, 'Your session changed, so your answer isn’t withdrawn yet. Try again.');
  const deps = await publishDeps(c, config);
  const by = { actorId: session.account.id, reason: '', region: requestRegion(c) };
  let outcome = await changeAnswer(deps, own, 'withdraw', by);
  if (outcome.status === 'conflict') {
    // A reviewer can have approved it since then. The author still wants it gone.
    const now = await findOwn(c, session, id);
    if (now) outcome = await changeAnswer(deps, now, 'withdraw', by);
  }
  // An admin suspended the account during this request.
  if (outcome.status === 'refused') return notWithdrawn(c, config, done, 'answer');
  if (outcome.status === 'conflict') {
    const now = await findOwn(c, session, id);
    if (!now || now.status === 'withdrawn') return c.redirect(done, 303);
    return show(
      now,
      409,
      'Someone else changed this answer, so it isn’t withdrawn. Look at it again.',
    );
  }
  return 'waiting' in outcome && outcome.waiting.length
    ? followsLater(c, config, 'Your answer is withdrawn', toOwnAnswer(id))
    : c.redirect(done, 303);
}

// For reviewers, moderators and admins

function registerModeration(app: Hono<AppEnv>, config: GazetteerConfig): void {
  app.get(`${ANSWERS_ADMIN_PATH}/:id`, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    if (!mayReview(session.account)) return notAllowed(c, config);
    return moderatedAnswer(c, config, session.account.trustLevel, c.req.param('id'));
  });

  app.post(`${ANSWERS_ADMIN_PATH}/:id`, (c) => decide(c, config, c.req.param('id')));
}

async function decide(c: AppCtx, config: GazetteerConfig, id: string) {
  const session = c.get('session');
  const body = await c.req.parseBody();
  const action = field(body.action);
  const sent = { reason: field(body.reason), version: field(body.version) };
  if (!isQuestionId(id) || !isAnswerAction(action)) return c.notFound();
  // Someone who is signed out gets back only what the form held, and nothing about the answer.
  if (!session)
    return page(
      c,
      renderUnsavedAnswerDecision(await appContext(c, config), {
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
  if (!mayReview(account) || !mayDecideAnswer(account.trustLevel, action))
    return notAllowed(c, config);
  const show = (status: 403 | 409 | 422, ...errors: string[]) =>
    moderatedAnswer(c, config, account.trustLevel, id, { ...sent, action, errors }, status);
  if (!csrfMatches(session, body.csrf))
    return show(403, 'Your session changed, so nothing was saved. Send it again.');
  const found = await findAnswer(c, id);
  if (!found) return c.notFound();
  const conflict = () =>
    show(409, 'Someone else changed this answer, so nothing was saved. Look at it again.');
  if (sent.version !== String(found.version) || !canDecideAnswerFrom(action, found.status))
    return conflict();
  // Without this, someone who only reviews could decide about an answer that they can't see.
  if (!canReviewAnswer(account.trustLevel, found, found.question)) return conflict();
  const { reason, errors } = checkAnswerAction(action, sent.reason);
  if (errors.length) return show(422, ...errors);

  const outcome = await changeAnswer(await publishDeps(c, config), found, action, {
    actorId: account.id,
    reason,
    region: requestRegion(c),
  });
  if (outcome.status === 'refused') return notAllowed(c, config, { withMenu: false });
  if (outcome.status === 'conflict') return conflict();
  const isReview = action === 'approve' || action === 'reject';
  const next = isReview
    ? { path: REVIEW_PATH, label: BACK_TO_QUEUE }
    : { path: moderatedAnswerPath(id), label: 'Back to this answer' };
  return 'waiting' in outcome && outcome.waiting.length
    ? followsLater(c, config, 'Your decision is saved', next)
    : c.redirect(next.path, 303);
}

/** The page where people decide about one answer. */
async function moderatedAnswer(
  c: AppCtx,
  config: GazetteerConfig,
  level: TrustLevel,
  id: string,
  sent?: SentAnswerDecision,
  status: 200 | 403 | 409 | 422 = 200,
) {
  const found = await findAnswer(c, id);
  if (!found) return c.notFound();
  if (!canReviewAnswer(level, found, found.question))
    return sent
      ? page(c, await alreadyDecided(c, config, 'answer'), status === 200 ? 409 : status)
      : c.redirect(REVIEW_PATH, 303);
  const changes = await new D1AnswerRepository(c.env.DB).changes(id);
  return page(
    c,
    renderModeratedAnswer(await appContext(c, config), {
      answer: found,
      actions: answerActions(level, found.status),
      // The form tells moderators that only they see the reason.
      changes: canModerateQuestions(level) ? changes : changes.map((c) => ({ ...c, reason: '' })),
      ...(sent ? { sent } : {}),
    }),
    status,
  );
}

async function findAnswer(c: AppCtx, id: string): Promise<AnswerToQuestion | null> {
  // The ids of answers look like those of questions.
  return isQuestionId(id) ? new D1AnswerRepository(c.env.DB).find(id) : null;
}
