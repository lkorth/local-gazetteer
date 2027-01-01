import type { AddedAccount, GazetteerConfig } from '@local-gazetteer/core';
import { RATE_LIMITS, checkNewAccount, waitInWords } from '@local-gazetteer/core';
import type { AddAccountView } from '@local-gazetteer/render';
import {
  ACCOUNTS_PATH,
  ADDED_ACCOUNTS_PATH,
  ADD_ACCOUNT_PATH,
  addedAccountPath,
  html,
  privacyPage,
  renderAddAccount,
  renderMessage,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import { accountsPage, notAllowed } from './account-admin-routes.js';
import { D1AccountRepository, mayManageAccounts } from './accounts.js';
import { D1AddedAccounts } from './added-accounts.js';
import { field } from './auth-routes.js';
import type { MailMessage, Mailer } from './mail.js';
import { randomId } from './random-id.js';
import type { Slot } from './rate-limiter.js';
import { D1RateLimiter } from './rate-limiter.js';
import type { AppCtx, AppEnv, WorkerOptions } from './session.js';
import {
  appContext,
  csrfMatches,
  linkOrigin,
  page,
  redirectToSignIn,
  requestRegion,
  resolveMailer,
} from './session.js';

const NO_MAILER = 'This site can’t send email yet, so nobody could sign in to a new account.';
const SESSION_CHANGED = 'Your session changed while this page was open.';

/**
 * An admin adds someone by email address, sends the email again after a failure, or removes the
 * address (decision 0030). `registerAccountAdminRoutes` calls this behind its check of the role.
 */
export function registerAddedAccountRoutes(
  app: Hono<AppEnv>,
  config: GazetteerConfig,
  options: WorkerOptions,
): void {
  app.get(ADD_ACCOUNT_PATH, async (c) => formPage(c, config, {}));

  app.post(ADD_ACCOUNT_PATH, async (c) => {
    const form = await c.req.parseBody();
    const sent = { email: field(form.email), trustLevel: field(form.trust_level) };
    const failed = (status: 401 | 403 | 409 | 422 | 429 | 503, error: string) =>
      formPage(c, config, { ...sent, errors: [error] }, status);
    const session = c.get('session');
    if (!session)
      return failed(
        401,
        'You’re signed out, so nothing was added. Sign in from another tab or window, then come back. Press the button once to refresh this form, then press it again to add the account.',
      );
    if (!csrfMatches(session, form.csrf))
      return failed(403, `${SESSION_CHANGED} Check the form, then send it again.`);
    const checked = checkNewAccount(sent);
    if (!checked.ok) return formPage(c, config, { ...sent, errors: checked.errors }, 422);
    const mailer = resolveMailer(c, options);
    if (!mailer) return failed(503, `${NO_MAILER} Nothing was added.`);

    const { email, trustLevel } = checked;
    const found = await find(c, email);
    if (found) return formPage(c, config, { ...sent, found }, 409);
    const slot = await takeSlot(c, session.account.id);
    if ('error' in slot) return failed(slot.status, `${slot.error} Nothing was added.`);

    const added = new D1AddedAccounts(c.env.DB);
    const entry = { id: randomId(), email, trustLevel };
    // An error can come after the entry was stored, so then the slot stays taken.
    const outcome = await added.add(entry, by(c, session.account.id));
    if (outcome !== 'done') {
      await new D1RateLimiter(c.env.DB).release(slot);
      if (outcome === 'not-admin') return notAllowed(c, config, { withMenu: false });
      const now = await find(c, email);
      return now
        ? formPage(c, config, { ...sent, found: now }, 409)
        : failed(409, 'Someone else changed this at the same moment. Send the form again.');
    }
    return sendEmail(c, config, mailer, { ...entry, attempt: 1 }, session.account.displayName);
  });

  app.post(`${ADDED_ACCOUNTS_PATH}/:id/email`, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c, ACCOUNTS_PATH);
    const form = await c.req.parseBody();
    const failed = (status: 403 | 429 | 503, error: string) =>
      accountsPage(c, config, [`${error} No email was sent.`], status);
    if (!csrfMatches(session, form.csrf)) return failed(403, SESSION_CHANGED);
    const mailer = resolveMailer(c, options);
    if (!mailer) return failed(503, NO_MAILER);
    const { id } = c.req.param();
    const added = new D1AddedAccounts(c.env.DB);
    // Someone else sent it, which the list shows, or the entry is gone.
    const nothingToSend = async () =>
      (await added.has(id)) ? c.redirect(addedAccountPath(id), 303) : gone(c, config, id);
    const attempt = field(form.attempt);
    if (!/^[1-9]\d{0,5}$/.test(attempt)) return nothingToSend();
    const slot = await takeSlot(c, session.account.id);
    if ('error' in slot) return failed(slot.status, slot.error);

    const entry = await added.startEmail(id, Number(attempt), session.account.id);
    if (entry) return sendEmail(c, config, mailer, entry, session.account.displayName);
    await new D1RateLimiter(c.env.DB).release(slot);
    if (!(await isStillAdmin(c, session.account.id)))
      return notAllowed(c, config, { withMenu: false });
    return nothingToSend();
  });

  app.post(`${ADDED_ACCOUNTS_PATH}/:id/remove`, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c, ACCOUNTS_PATH);
    if (!csrfMatches(session, (await c.req.parseBody()).csrf))
      return accountsPage(c, config, [`${SESSION_CHANGED} Nothing was removed.`], 403);
    const { id } = c.req.param();
    const outcome = await new D1AddedAccounts(c.env.DB).remove(id, by(c, session.account.id));
    if (outcome === 'not-admin') return notAllowed(c, config, { withMenu: false });
    return outcome === 'gone' ? gone(c, config, id) : c.redirect(ACCOUNTS_PATH, 303);
  });
}

const by = (c: AppCtx, actorId: string) => ({
  actorId,
  region: requestRegion(c),
  now: new Date(),
  newId: () => crypto.randomUUID(),
});

async function formPage(
  c: AppCtx,
  config: GazetteerConfig,
  view: AddAccountView,
  status: 200 | 401 | 403 | 409 | 422 | 429 | 503 = 200,
) {
  return page(c, renderAddAccount(await appContext(c, config), view), status);
}

/** Why this address can't be added: it has an account, or an admin added it before. */
async function find(c: AppCtx, email: string): Promise<AddAccountView['found'] | null> {
  const account = await new D1AccountRepository(c.env.DB).findByEmail(email);
  if (account)
    return {
      kind: 'account',
      id: account.id,
      displayName: account.displayName,
      isSuspended: account.status === 'suspended',
    };
  const entry = await new D1AddedAccounts(c.env.DB).findByEmail(email);
  return entry && { kind: 'added', id: entry.id, trustLevel: entry.trustLevel };
}

/** The email leaves the site for someone who didn't ask for it, so without a limit none is sent. */
async function takeSlot(
  c: AppCtx,
  adminId: string,
): Promise<Extract<Slot, { allowed: true }> | { status: 429 | 503; error: string }> {
  const rule = RATE_LIMITS.accountAdd;
  try {
    const slot = await new D1RateLimiter(c.env.DB).take(`add-account:${adminId}`, rule, new Date());
    if (slot.allowed) return slot;
    c.header('retry-after', String(slot.retryAfter));
    return {
      status: 429,
      error: `You’ve reached your limit of ${rule.requests} of these emails a day. Try again in ${waitInWords(slot.retryAfter)}.`,
    };
  } catch (error) {
    console.error('the rate limit of added accounts failed, so nothing was added', error);
    return {
      status: 503,
      error: 'The site can’t send this email right now. Try again in a few minutes.',
    };
  }
}

/** The role as it is now. The one in the session is from the start of the request. */
async function isStillAdmin(c: AppCtx, id: string): Promise<boolean> {
  const account = await new D1AccountRepository(c.env.DB).find(id);
  return account !== null && mayManageAccounts(account);
}

/** For an entry that isn't there any more. */
async function gone(c: AppCtx, config: GazetteerConfig, id: string) {
  const account = await new D1AddedAccounts(c.env.DB).accountOf(id);
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title: account ? 'This person has an account now' : 'This email address isn’t on the list',
      path: ACCOUNTS_PATH,
      paragraphs: account
        ? [
            html`They signed in before you pressed the button. You can change the role of <a href="${ACCOUNTS_PATH}/${encodeURIComponent(account.id)}">${account.displayName}</a> or suspend the account.`,
          ]
        : [
            html`Another admin may have removed it already. <a href="${ACCOUNTS_PATH}">Back to the accounts</a>`,
          ],
    }),
    409,
  );
}

/**
 * Sends the email and keeps what became of it. The entry is stored before, so a failure loses
 * nothing, and the admin decides about another try. If the server stops in between, the entry
 * still says `sending`, and the list tells that nobody knows.
 */
async function sendEmail(
  c: AppCtx,
  config: GazetteerConfig,
  mailer: Mailer,
  entry: Pick<AddedAccount, 'id' | 'email' | 'attempt'>,
  adminName: string,
) {
  const added = new D1AddedAccounts(c.env.DB);
  const finish = async (status: 'sent' | 'failed') => {
    try {
      await added.finishEmail(entry.id, entry.attempt, status);
    } catch (error) {
      console.error('keeping what became of an email about an added account failed', error);
    }
  };
  const origin = linkOrigin(c, config);
  const signIn = `${origin}/login`;
  try {
    await mailer.send({ to: entry.email, ...addedMessage(config, adminName, origin) });
  } catch (error) {
    console.error('sending an email about an added account failed', error);
    await finish('failed');
    return page(
      c,
      renderMessage(await appContext(c, config), {
        title: 'The email couldn’t be sent',
        path: ACCOUNTS_PATH,
        paragraphs: [
          html`<strong>${entry.email}</strong> is added, so this person can sign in, but they don’t know it yet.`,
          html`Wait a few minutes, then send the email again from <a href="${addedAccountPath(entry.id)}">the list of accounts</a>. You can also tell them yourself to sign in at ${signIn}.`,
        ],
      }),
      502,
    );
  }
  await finish('sent');
  return c.redirect(addedAccountPath(entry.id), 303);
}

/**
 * It has no link that signs in, because such a link works for 15 minutes only. It names the privacy
 * page, because someone else gave the site this address.
 */
export function addedMessage(
  config: GazetteerConfig,
  adminName: string,
  origin: string,
): Pick<MailMessage, 'subject' | 'text'> {
  const { name } = config.site;
  const privacy = privacyPage(config);
  return {
    subject: `You can now join ${name}`,
    text: `${adminName}, who helps run ${name}, added your email address so that you can have an account there.

To start, enter this email address on the sign-in page:

${origin}/login

We’ll then send you a link that signs you in, and you choose the name that people see.${config.geoGate?.edit ? ' You can do this from anywhere.' : ''}

If you don’t want an account, ignore this email. There’s no account until you sign in.
${privacy ? `\nWhat ${name} keeps about you: ${origin}${privacy.path}\n` : ''}`,
  };
}
