import type { GazetteerConfig, RateLimitRule, RelyingParty } from '@local-gazetteer/core';
import {
  MAX_PASSKEYS,
  PASSKEY_CHALLENGE_TTL_MS,
  RATE_LIMITS,
  checkPasskeyName,
  isCounterPlausible,
  normalizePasskeyName,
  safeNextPath,
  waitInWords,
} from '@local-gazetteer/core';
import type { PasskeyView } from '@local-gazetteer/render';
import {
  PASSKEYS_PATH,
  PASSKEY_OFFER_PATH,
  PASSKEY_SIGN_IN_PATH,
  html,
  renderMessage,
  renderPasskey,
  renderPasskeyOffer,
  signInPath,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Session } from './accounts.js';
import { D1AccountRepository, randomToken, sha256Hex } from './accounts.js';
import { accountPage, accountSuspended, field, offersPasskey, signInPage } from './auth-routes.js';
import { clientKey } from './client-key.js';
import type { Actor, BoundChallenge } from './passkeys.js';
import { D1PasskeyRepository } from './passkeys.js';
import { D1RateLimiter } from './rate-limiter.js';
import type { AppCtx, AppEnv, WorkerOptions } from './session.js';
import {
  appContext,
  cookieFor,
  csrfMatches,
  linkOrigin,
  page,
  redirectToSignIn,
  relyingParty,
  requestRegion,
  resolveMailer,
  startSession,
} from './session.js';
import {
  addOptions,
  readAddAnswer,
  readSignInAnswer,
  signInOptions,
  verifyAdded,
  verifySignIn,
} from './webauthn.js';

const NOT_HERE = 'Passkeys do not work at this address. Use the link by email.';
const TOO_LATE =
  'The passkey was not used in time, or this page was sent twice. Try again, or ask for a sign-in link.';
/** The same for every reason, so that nobody learns which passkeys and accounts exist. */
const NOT_ACCEPTED =
  'This passkey does not work here. It may have been removed from its account. Ask for a sign-in link instead.';
const NOT_ADDED =
  'The passkey was not added. If your device lists it already, delete it there, and then try again.';
const NOT_ADDED_SIGNED_OUT = 'The passkey was not added to your account.';
const NO_EMAIL = 'Your account has no email address, so it cannot have a passkey.';
const SESSION_CHANGED = 'your session changed meanwhile, so nothing happened. Try again';

/**
 * Passkeys (decision 0019): sign in with one, add one to an account, and manage them. The
 * script from `packages/passkeys` asks an `/options` route for a challenge and then sends the
 * form of the page with the answer. Everything else is a plain form.
 */
export function registerPasskeyRoutes(
  app: Hono<AppEnv>,
  config: GazetteerConfig,
  options: WorkerOptions,
): void {
  for (const path of [
    `${PASSKEY_SIGN_IN_PATH}/*`,
    `${PASSKEYS_PATH}/*`,
    PASSKEY_OFFER_PATH,
    '/account/sign-out-others',
  ])
    app.use(path, async (c, next) => {
      // Our forms and our script send nothing else, and a parser for another type can throw.
      const type = c.req.header('content-type') ?? '';
      if (c.req.method === 'POST' && !/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(type))
        return c.text('Send this as a form.', 415, { 'cache-control': 'no-store' });
      return next();
    });

  app.post(`${PASSKEY_SIGN_IN_PATH}/options`, async (c) => {
    const party = relyingParty(c, config);
    if (!party) return refuse(c, 404, NOT_HERE);
    const now = new Date();
    // Someone may have no other way to sign in right now, and this sends no email.
    const wait = await waitFor(
      c,
      'passkeyPerClient',
      () => clientKey(c, 'passkey', now),
      now,
    ).catch(() => null);
    if (wait !== null)
      return refuse(
        c,
        429,
        `Too many tries with a passkey from your network. Try again in ${waitInWords(wait)}, or ask for a sign-in link.`,
        wait,
      );
    const publicKey = await signInOptions(party);
    // Two tabs of one browser share the token, so both can have a challenge.
    const cookie = cookieFor(c, 'passkey');
    const token = browserToken(c) ?? randomToken();
    const browserHash = await sha256Hex(token);
    await new D1PasskeyRepository(c.env.DB).startChallenge(
      { challenge: publicKey.challenge, purpose: 'sign-in', browserHash },
      now,
    );
    setCookie(c, cookie.name, token, {
      httpOnly: true,
      secure: cookie.secure,
      sameSite: 'Strict',
      path: '/',
      maxAge: PASSKEY_CHALLENGE_TTL_MS / 1000,
    });
    return c.json(publicKey, 200, { 'cache-control': 'no-store' });
  });

  app.post(PASSKEY_SIGN_IN_PATH, async (c) => {
    const form = await c.req.parseBody();
    const next = safeNextPath(field(form.next));
    const failed = (error: string) => signInPage(c, config, { next, errors: [error] }, 400);
    const party = relyingParty(c, config);
    if (!party) return failed(NOT_HERE);

    const answer = await readSignInAnswer(field(form.credential));
    if (!answer) return failed(NOT_ACCEPTED);
    const token = browserToken(c);
    const passkeys = new D1PasskeyRepository(c.env.DB);
    const now = new Date();
    const challenge = token && {
      challenge: answer.challenge,
      purpose: 'sign-in' as const,
      browserHash: await sha256Hex(token),
    };
    if (!challenge || !(await passkeys.takeChallenge(challenge, now))) return failed(TOO_LATE);

    const passkey = await passkeys.findByCredentialId(answer.response.id, party.id);
    if (!passkey || answer.response.response.userHandle !== passkey.handle)
      return failed(NOT_ACCEPTED);
    const verified = await verifySignIn(party, answer, passkey);
    if (!verified) return failed(NOT_ACCEPTED);

    const { account } = passkey;
    // Said only after the signature proved that the visitor has the passkey, as with the link.
    if (account.status === 'suspended') return accountSuspended(c, config);
    if (!(await passkeys.recordUse(passkey.id, verified.signCount, now)))
      return failed(NOT_ACCEPTED);
    if (!isCounterPlausible(passkey.signCount, verified.signCount))
      // A sign that a copy of a security key exists, but no proof: some keys count wrong. The
      // person can always sign in by email, so refusing the key would protect nothing.
      await new D1AccountRepository(c.env.DB).audit({
        id: crypto.randomUUID(),
        actorId: account.id,
        action: 'account.passkey-counter',
        target: account.id,
        region: requestRegion(c),
        createdAt: now.toISOString(),
        detail: { passkey: passkey.id, counter: [passkey.signCount, verified.signCount] },
      });
    // An admin can suspend the account at any moment before this.
    if (!(await startSession(c, account))) return accountSuspended(c, config);
    const cookie = cookieFor(c, 'passkey');
    deleteCookie(c, cookie.name, { path: '/', secure: cookie.secure });
    return c.redirect(next, 303);
  });

  app.post(`${PASSKEYS_PATH}/options`, async (c) => {
    const session = c.get('session');
    if (!session) return refuse(c, 401, 'You are signed out. Sign in, and then add the passkey.');
    const form = await c.req.parseBody();
    if (!csrfMatches(session, form.csrf))
      return refuse(c, 403, 'Your session changed meanwhile. Load this page again.');
    const party = relyingParty(c, config);
    if (!party) return refuse(c, 404, NOT_HERE);
    // Checked before the device makes a passkey that the site would then not take.
    const [problem] = checkPasskeyName(field(form.name));
    if (problem) return refuse(c, 422, sentence(problem));

    const passkeys = new D1PasskeyRepository(c.env.DB);
    const { account } = session;
    if ((await passkeys.list(account.id)).length >= MAX_PASSKEYS) return refuse(c, 409, full());
    const now = new Date();
    let wait: number | null;
    try {
      wait = await waitFor(c, 'passkeyPerAccount', async () => `passkey:${account.id}`, now);
    } catch {
      return refuse(c, 503, 'The site cannot add a passkey right now. Try again in a few minutes.');
    }
    if (wait !== null)
      return refuse(
        c,
        429,
        `You tried to add a passkey too often. Try again in ${waitInWords(wait)}.`,
        wait,
      );
    const owner = await passkeys.owner(account, party.id, randomToken());
    if (!owner) return refuse(c, 409, NO_EMAIL);
    const publicKey = await addOptions(party, config.site.name, owner);
    await passkeys.startChallenge(sessionChallenge(session, publicKey.challenge), now);
    return c.json(publicKey, 200, { 'cache-control': 'no-store' });
  });

  app.post(PASSKEYS_PATH, async (c) => {
    const session = c.get('session');
    const form = await c.req.parseBody();
    const typed = field(form.name);
    // Only the form on the page of the offer has this field. Its answers stay on that page.
    const next = typeof form.next === 'string' ? safeNextPath(form.next) : null;
    if (!session) return signedOut(c, config, NOT_ADDED_SIGNED_OUT, next);
    const failed = (status: 400 | 403 | 409, error: string) =>
      next === null
        ? accountPage(c, config, session, { errors: [error], newPasskeyName: typed }, status)
        : offerPage(c, config, next, [error], status);
    const party = relyingParty(c, config);
    // There is no offer where passkeys cannot work.
    if (!party && next !== null) return c.redirect(next, 303);
    if (!csrfMatches(session, form.csrf)) return failed(403, SESSION_CHANGED);
    if (!party) return failed(400, NOT_HERE);

    const answer = await readAddAnswer(field(form.credential));
    if (!answer) return failed(400, NOT_ADDED);
    const passkeys = new D1PasskeyRepository(c.env.DB);
    const by = actor(c, session);
    if (!(await passkeys.takeChallenge(sessionChallenge(session, answer.challenge), by.now)))
      return failed(400, NOT_ADDED);
    const verified = await verifyAdded(party, answer);
    if (!verified) return failed(400, NOT_ADDED);

    const id = crypto.randomUUID();
    // The device has the passkey by now, so a name that changed into a bad one does not stop it.
    const name = normalizePasskeyName(checkPasskeyName(typed).length ? '' : typed);
    const outcome = await passkeys.add(
      { ...verified, id, name, relyingPartyId: party.id },
      by,
      session.idHash,
    );
    if (outcome === 'taken') return failed(409, NOT_ADDED);
    if (outcome === 'full') return failed(409, full());
    if (outcome === 'no-email') return failed(409, NO_EMAIL);
    if (outcome === 'signed-out') return signedOut(c, config, NOT_ADDED_SIGNED_OUT, next);
    tellOwner(c, options, session, {
      subject: `A passkey was added to your account at ${config.site.name}`,
      text: `The passkey “${name}” was added to your account at ${config.site.name}. It can sign in to your account.

If you added it, there is nothing to do.

If you did not, someone else is signed in to your account. Open the page below, remove the passkey, and sign out every other browser.

${linkOrigin(c, config)}/account
`,
    });
    return c.redirect(next ?? `/account#passkey-${id}`, 303);
  });

  // The offer after a sign-in with a link. Its form to add a passkey goes to the route above.
  app.get(PASSKEY_OFFER_PATH, async (c) => {
    const session = c.get('session');
    const next = safeNextPath(c.req.query('next'));
    if (!session) return redirectToSignIn(c, next);
    if (!(await offersPasskey(c, config, session.account))) return c.redirect(next, 303);
    return offerPage(c, config, next);
  });

  app.post(PASSKEY_OFFER_PATH, async (c) => {
    const session = c.get('session');
    const form = await c.req.parseBody();
    const next = safeNextPath(field(form.next));
    if (!session) return redirectToSignIn(c, next);
    if (!csrfMatches(session, form.csrf))
      // The account of this session can be another one, or have answered in another tab.
      return (await offersPasskey(c, config, session.account))
        ? offerPage(c, config, next, [SESSION_CHANGED], 403)
        : c.redirect(next, 303);
    try {
      await new D1PasskeyRepository(c.env.DB).declineOffer(session.account.id, new Date());
    } catch (error) {
      // The person wants to go on. At worst, the next link brings the offer again.
      console.error('storing the answer to the offer of a passkey failed', error);
    }
    return c.redirect(next, 303);
  });

  app.get(`${PASSKEYS_PATH}/:id`, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    return passkeyPage(c, config, session);
  });

  app.post(`${PASSKEYS_PATH}/:id/name`, async (c) => {
    const session = c.get('session');
    const form = await c.req.parseBody();
    const typedName = field(form.name);
    if (!session) return signedOut(c, config, html`The passkey was not renamed to “${typedName}”.`);
    const failed = (status: 403 | 422, errors: string[]) =>
      passkeyPage(c, config, session, { typedName, errors }, status);
    if (!csrfMatches(session, form.csrf)) return failed(403, [SESSION_CHANGED]);
    const problems = checkPasskeyName(typedName);
    if (problems.length) return failed(422, problems);
    const id = c.req.param('id');
    const passkeys = new D1PasskeyRepository(c.env.DB);
    if (!(await passkeys.rename(session.account.id, id, normalizePasskeyName(typedName))))
      return c.notFound();
    return c.redirect(`/account#passkey-${id}`, 303);
  });

  app.post(`${PASSKEYS_PATH}/:id/remove`, async (c) => {
    const session = c.get('session');
    if (!session) return signedOut(c, config, 'The passkey was not removed.');
    const form = await c.req.parseBody();
    if (!csrfMatches(session, form.csrf))
      return passkeyPage(c, config, session, { errors: [SESSION_CHANGED] }, 403);
    const id = c.req.param('id');
    const passkeys = new D1PasskeyRepository(c.env.DB);
    const passkey = await passkeys.find(session.account.id, id);
    if (!passkey || !(await passkeys.remove(id, actor(c, session)))) return c.notFound();
    tellOwner(c, options, session, {
      subject: `A passkey was removed from your account at ${config.site.name}`,
      text: `The passkey “${passkey.name}” was removed from your account at ${config.site.name}. It can no longer sign in.

If you removed it, there is nothing to do.

If you did not, someone else is signed in to your account. Open the page below, sign out every other browser, and remove each passkey that you do not know.

${linkOrigin(c, config)}/account
`,
    });
    return c.redirect('/account#passkeys', 303);
  });

  app.post('/account/sign-out-others', async (c) => {
    const session = c.get('session');
    if (!session) return signedOut(c, config, 'No other browser was signed out.');
    const form = await c.req.parseBody();
    if (!csrfMatches(session, form.csrf))
      return accountPage(c, config, session, { errors: [SESSION_CHANGED] }, 403);
    await new D1AccountRepository(c.env.DB).endOtherSessions(session, requestRegion(c), new Date());
    return c.redirect('/account#browsers', 303);
  });
}

const full = () =>
  `An account can have ${MAX_PASSKEYS} passkeys, and yours has that many. Remove one first.`;

/** An answer to the script, which shows the message. */
function refuse(
  c: AppCtx,
  status: 401 | 403 | 404 | 409 | 422 | 429 | 503,
  message: string,
  retryAfter?: number,
) {
  return c.json({ message }, status, {
    'cache-control': 'no-store',
    ...(retryAfter === undefined ? {} : { 'retry-after': String(retryAfter) }),
  });
}

/** A problem from core, as a sentence of its own. */
const sentence = (problem: string) => `${problem.charAt(0).toUpperCase()}${problem.slice(1)}.`;

/**
 * Takes a slot of a limit. Returns the seconds to wait, or null to go on. Logs an error of the
 * limiter and throws it, because each route decides what that means.
 */
async function waitFor(
  c: AppCtx,
  limit: 'passkeyPerClient' | 'passkeyPerAccount',
  key: () => Promise<string>,
  now: Date,
): Promise<number | null> {
  const rule: RateLimitRule = RATE_LIMITS[limit];
  try {
    const slot = await new D1RateLimiter(c.env.DB).take(await key(), rule, now);
    return slot.allowed ? null : slot.retryAfter;
  } catch (error) {
    console.error('the passkey rate limit failed', error);
    throw error;
  }
}

/** The token of the cookie that ties a sign-in challenge to this browser. */
function browserToken(c: AppCtx): string | null {
  const token = getCookie(c, cookieFor(c, 'passkey').name) ?? '';
  return /^[\w-]{43}$/.test(token) ? token : null;
}

/** A challenge to add a passkey belongs to the session, so it ends with it. */
function sessionChallenge(session: Session, challenge: string): BoundChallenge {
  return { challenge, purpose: 'add', browserHash: session.idHash };
}

function actor(c: AppCtx, session: Session): Actor {
  return { accountId: session.account.id, region: requestRegion(c), now: new Date() };
}

async function offerPage(
  c: AppCtx,
  config: GazetteerConfig,
  next: string,
  errors: readonly string[] = [],
  status: 200 | 400 | 403 | 409 = 200,
) {
  return page(c, renderPasskeyOffer(await appContext(c, config), { next, errors }), status);
}

/** The page of one passkey of this account, or the 404 page. */
async function passkeyPage(
  c: AppCtx,
  config: GazetteerConfig,
  session: Session,
  sent: Pick<PasskeyView, 'typedName' | 'errors'> = {},
  status: 200 | 403 | 422 = 200,
) {
  const passkeys = new D1PasskeyRepository(c.env.DB);
  const passkey = await passkeys.find(session.account.id, c.req.param('id') ?? '');
  if (!passkey) return c.notFound();
  const party: RelyingParty | null = relyingParty(c, config);
  const view = { passkey, relyingPartyId: party?.id ?? null, ...sent };
  return page(c, renderPasskey(await appContext(c, config), view), status);
}

/**
 * For a form that someone sent after they were signed out. It says what did not happen. After the
 * offer of a passkey, `next` is where the person was going.
 */
async function signedOut(
  c: AppCtx,
  config: GazetteerConfig,
  what: Parameters<typeof renderMessage>[1]['paragraphs'][number],
  next: string | null = null,
) {
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title: 'You are signed out',
      path: '/account',
      paragraphs: [
        what,
        next === null
          ? html`<a href="${signInPath('/account')}">Sign in</a>, and then do it again on your account page.`
          : html`<a href="${signInPath(next)}">Sign in</a> again to go on. You can add a passkey later on your account page.`,
      ],
    }),
    401,
  );
}

/**
 * Emails the owner of the account after the answer, because a change of the passkeys asks for no
 * confirmation. If that fails, the change stays and the log says so.
 */
function tellOwner(
  c: AppCtx,
  options: WorkerOptions,
  session: Session,
  message: { subject: string; text: string },
): void {
  const send = async () => {
    const mailer = resolveMailer(c, options);
    const to = await new D1AccountRepository(c.env.DB).findEmail(session.account.id);
    if (!mailer || !to) throw new Error(mailer ? 'the account has no address' : 'no mailer');
    await mailer.send({ to, ...message });
  };
  c.executionCtx.waitUntil(
    send().catch((error: unknown) =>
      console.error('sending an email about a passkey failed', error),
    ),
  );
}
