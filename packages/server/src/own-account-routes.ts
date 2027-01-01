import type { GazetteerConfig } from '@local-gazetteer/core';
import {
  RATE_LIMITS,
  checkDisplayName,
  editsStillNeeded,
  waitInWords,
} from '@local-gazetteer/core';
import type { AccountView, NameView } from '@local-gazetteer/render';
import {
  ACCOUNT_PATH,
  NAME_PATH,
  OWN_EDITS_PATH,
  html,
  renderAccount,
  renderMessage,
  renderNameForm,
  renderOwnEdits,
  signInPath,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import type { Session } from './accounts.js';
import { D1AccountRepository } from './accounts.js';
import { field } from './auth-routes.js';
import { createPublishDeps } from './deps.js';
import type { NameOutcome } from './display-name.js';
import { changeDisplayName } from './display-name.js';
import { edgeCache } from './edit-routes.js';
import { moderationFor } from './moderation.js';
import { D1OwnEdits } from './own-edits.js';
import { D1PhotoRepository } from './photo-repository.js';
import { D1AnswerRepository } from './answer-repository.js';
import { D1QuestionRepository } from './question-repository.js';
import { D1PasskeyRepository } from './passkeys.js';
import type { Slot } from './rate-limiter.js';
import { D1RateLimiter } from './rate-limiter.js';
import type { AppCtx, AppEnv } from './session.js';
import {
  appContext,
  csrfMatches,
  page,
  redirectToSignIn,
  relyingParty,
  requestRegion,
} from './session.js';

/** Edits on the account page itself. The rest is on a page of its own. */
const LATEST_EDITS = 3;
const EDITS_PER_PAGE = 50;
/** Photos on the account page itself. */
const LATEST_PHOTOS = 4;
/** Answers on the account page itself. */
const LATEST_ANSWERS = 3;
/** Questions on the account page itself. */
const LATEST_QUESTIONS = 3;

export const SESSION_CHANGED =
  'Your session changed while this page was open, so nothing happened. Try again.';

/** The pages for a person's own account (decision 0022). The passkeys are in passkey-routes.ts. */
export function registerOwnAccountRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  app.get(ACCOUNT_PATH, async (c) => {
    const session = c.get('session');
    return session ? accountPage(c, config, session) : redirectToSignIn(c, ACCOUNT_PATH);
  });

  app.get(OWN_EDITS_PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    const onlyWaiting = c.req.query('show') === 'waiting';
    const asked = c.req.query('page') ?? '';
    const number = /^[1-9]\d{0,5}$/.test(asked) ? Number(asked) : 1;
    const edits = await new D1OwnEdits(c.env.DB).list(session.account.id, {
      // One more than fits, to know if another page follows.
      limit: EDITS_PER_PAGE + 1,
      offset: (number - 1) * EDITS_PER_PAGE,
      onlyWaiting,
    });
    return page(
      c,
      renderOwnEdits(await appContext(c, config), {
        edits: edits.slice(0, EDITS_PER_PAGE),
        onlyWaiting,
        page: number,
        hasNext: edits.length > EDITS_PER_PAGE,
      }),
    );
  });

  app.get(NAME_PATH, async (c) => {
    const session = c.get('session');
    return session ? namePage(c, config, session) : redirectToSignIn(c);
  });

  app.post(NAME_PATH, async (c) => {
    const session = c.get('session');
    const form = await c.req.parseBody();
    const typedName = field(form.display_name);
    const nobody = () =>
      signedOut(c, config, html`Your display name wasn’t changed to “${typedName}”.`);
    if (!session) return nobody();
    const failed = (status: 403 | 422 | 429 | 503, error: string) =>
      namePage(c, config, session, { typedName, errors: [error] }, status);
    if (!csrfMatches(session, form.csrf)) return failed(403, SESSION_CHANGED);
    const [problem] = checkDisplayName(typedName);
    if (problem) return failed(422, problem);
    const name = typedName.trim();
    if (name === session.account.displayName) return c.redirect(ACCOUNT_PATH, 303);

    // This reads the vocabulary. It comes before the limit, so a failure here takes no slot.
    const deps = await createPublishDeps(c.env, config, {
      origin: config.site.origin,
      cache: edgeCache(),
    });
    const limiter = new D1RateLimiter(c.env.DB);
    let slot: Slot;
    try {
      slot = await limiter.take(`name:${session.account.id}`, RATE_LIMITS.nameChange, new Date());
    } catch (error) {
      // Without the limit, someone could take one name after another. Nobody needs a new name now.
      console.error('the rate limit of new names failed, so the name stays', error);
      return failed(
        503,
        'The site can’t change your display name right now. Try again in a few minutes.',
      );
    }
    if (!slot.allowed) {
      c.header('retry-after', String(slot.retryAfter));
      return failed(
        429,
        `You’ve changed your display name ${RATE_LIMITS.nameChange.requests} times today, which is the limit. Try again in ${waitInWords(slot.retryAfter)}.`,
      );
    }
    // An error can come after the name was stored, so then the slot stays taken.
    const outcome: NameOutcome = await changeDisplayName(
      c.env.DB,
      deps,
      session,
      name,
      requestRegion(c),
    );
    if (outcome.status !== 'changed') await limiter.release(slot);
    if (outcome.status === 'signed-out') return nobody();
    if (outcome.status === 'busy')
      return failed(503, 'The site is very busy right now. Try again in a moment.');
    if (outcome.status === 'changed' && outcome.waiting.length)
      return page(
        c,
        renderMessage(await appContext(c, config), {
          title: 'Your display name has changed',
          path: NAME_PATH,
          paragraphs: [
            'Some pages still show the old name. The site updates them automatically, usually within an hour.',
            html`<a href="${ACCOUNT_PATH}">Back to your account</a>`,
          ],
        }),
      );
    return c.redirect(ACCOUNT_PATH, 303);
  });
}

/** The account page. `sent` holds the problems of a form on it, and what was typed there. */
export async function accountPage(
  c: AppCtx,
  config: GazetteerConfig,
  session: Session,
  sent: Pick<AccountView, 'errors' | 'newPasskeyName'> = {},
  status: 200 | 400 | 403 | 409 = 200,
) {
  const { account } = session;
  const accounts = new D1AccountRepository(c.env.DB);
  const ownEdits = new D1OwnEdits(c.env.DB);
  const party = relyingParty(c, config);
  const [
    email,
    standing,
    moderation,
    edits,
    waitingEdits,
    photos,
    questions,
    answers,
    passkeys,
    otherBrowsers,
  ] = await Promise.all([
    accounts.findEmail(account.id),
    accounts.standing(account),
    moderationFor(c.env.DB, config, account),
    ownEdits.list(account.id, { limit: LATEST_EDITS + 1 }),
    ownEdits.countWaiting(account.id),
    new D1PhotoRepository(c.env.DB).latest({ limit: LATEST_PHOTOS + 1 }, account.id),
    new D1QuestionRepository(c.env.DB).latest({ limit: LATEST_QUESTIONS + 1 }, account.id),
    new D1AnswerRepository(c.env.DB).latest({ limit: LATEST_ANSWERS + 1 }, account.id),
    party ? new D1PasskeyRepository(c.env.DB).list(account.id) : null,
    accounts.countOtherSessions(session, new Date()),
  ]);
  return page(
    c,
    renderAccount(await appContext(c, config), {
      displayName: account.displayName,
      email,
      role: account.trustLevel,
      editsStillNeeded: editsStillNeeded(standing, config.moderation),
      moderation,
      edits: edits.slice(0, LATEST_EDITS),
      hasMoreEdits: edits.length > LATEST_EDITS,
      waitingEdits,
      otherBrowsers,
      photos: photos.slice(0, LATEST_PHOTOS),
      hasMorePhotos: photos.length > LATEST_PHOTOS,
      questions: questions.slice(0, LATEST_QUESTIONS),
      hasMoreQuestions: questions.length > LATEST_QUESTIONS,
      answers: answers.slice(0, LATEST_ANSWERS),
      hasMoreAnswers: answers.length > LATEST_ANSWERS,
      takesPhotos: c.env.IMAGES !== undefined,
      ...(party && passkeys ? { passkeys: { list: passkeys, relyingPartyId: party.id } } : {}),
      ...sent,
    }),
    status,
  );
}

async function namePage(
  c: AppCtx,
  config: GazetteerConfig,
  session: Session,
  sent: Pick<NameView, 'typedName' | 'errors'> = {},
  status: 200 | 403 | 422 | 429 | 503 = 200,
) {
  const view = {
    displayName: session.account.displayName,
    changesPerDay: RATE_LIMITS.nameChange.requests,
    ...sent,
  };
  return page(c, renderNameForm(await appContext(c, config), view), status);
}

/**
 * For a form that someone sent after they were signed out. It says what did not happen. After the
 * offer of a passkey, `next` is where the person was going.
 */
export async function signedOut(
  c: AppCtx,
  config: GazetteerConfig,
  what: Parameters<typeof renderMessage>[1]['paragraphs'][number],
  next: string | null = null,
) {
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title: 'You’re signed out',
      path: ACCOUNT_PATH,
      paragraphs: [
        what,
        next === null
          ? html`<a href="${signInPath(ACCOUNT_PATH)}">Sign in</a>, then try again on your account page.`
          : html`<a href="${signInPath(next)}">Sign in</a> again to continue. You can add a passkey later on your account page.`,
      ],
    }),
    401,
  );
}
