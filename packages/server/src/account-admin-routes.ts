import type { AccountChange, AccountDetails, GazetteerConfig } from '@local-gazetteer/core';
import { checkAccountEdit } from '@local-gazetteer/core';
import type { SentAccountForm } from '@local-gazetteer/render';
import {
  ACCOUNTS_PATH,
  accountPath,
  html,
  renderAccountAdmin,
  renderAccountSearch,
  renderAccounts,
  renderMessage,
  renderRemoveAccount,
  renderUnsavedAccountForm,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import { D1AccountAdmin } from './account-admin.js';
import { removeAccount } from './account-removal.js';
import { mayManageAccounts } from './accounts.js';
import { registerAddedAccountRoutes } from './added-account-routes.js';
import { D1AddedAccounts } from './added-accounts.js';
import { field } from './auth-routes.js';
import { createPublishDeps } from './deps.js';
import { edgeCache } from './edit-routes.js';
import type { AppCtx, AppEnv, WorkerOptions } from './session.js';
import {
  appContext,
  csrfMatches,
  endSession,
  page,
  redirectToSignIn,
  requestRegion,
} from './session.js';

const ACCOUNTS_PER_PAGE = 50;
const SEARCH_LIMIT = 50;
const RECENT_CHANGES = 20;
const CHANGES_OF_ACCOUNT = 100;
const NAMES_OF_ACCOUNT = 50;
/** The longest email address. A display name is shorter. */
const MAX_QUERY_LENGTH = 254;

/** The admin pages for accounts (decisions 0018, 0030 and 0040). Only for admins. */
export function registerAccountAdminRoutes(
  app: Hono<AppEnv>,
  config: GazetteerConfig,
  options: WorkerOptions,
): void {
  app.use(`${ACCOUNTS_PATH}/*`, async (c, next) => {
    const session = c.get('session');
    // A form that a signed-out admin sends comes back with its text.
    if (!session) return c.req.method === 'POST' ? next() : redirectToSignIn(c);
    if (!mayManageAccounts(session.account)) return notAllowed(c, config);
    return next();
  });

  app.get(ACCOUNTS_PATH, async (c) => accountsPage(c, config));

  // A POST, because a name or an email address must not get into a URL. It changes nothing,
  // so it needs no CSRF token.
  app.post(ACCOUNTS_PATH, async (c) => {
    if (!c.get('session')) return redirectToSignIn(c);
    const query = field((await c.req.parseBody()).q)
      .trim()
      .slice(0, MAX_QUERY_LENGTH);
    if (!query) return c.redirect(ACCOUNTS_PATH, 303);
    const found = await new D1AccountAdmin(c.env.DB).search(query, SEARCH_LIMIT + 1);
    return page(
      c,
      renderAccountSearch(await appContext(c, config), {
        query,
        found: found.slice(0, SEARCH_LIMIT),
        hasMore: found.length > SEARCH_LIMIT,
      }),
    );
  });

  // Before the page of an account, whose address would match too.
  registerAddedAccountRoutes(app, config, options);

  app.get(
    `${ACCOUNTS_PATH}/:id`,
    async (c) => (await accountPage(c, config, c.req.param('id'))) ?? c.notFound(),
  );

  app.post(`${ACCOUNTS_PATH}/:id/role`, async (c) => {
    const body = await c.req.parseBody();
    return changeAccount(c, config, body, { trustLevel: field(body.trust_level) });
  });

  app.post(`${ACCOUNTS_PATH}/:id/status`, async (c) => {
    const body = await c.req.parseBody();
    return changeAccount(c, config, body, { status: field(body.status) });
  });

  app.get(`${ACCOUNTS_PATH}/:id/remove`, async (c) => removalPage(c, config));

  app.post(`${ACCOUNTS_PATH}/:id/remove`, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    const body = await c.req.parseBody();
    const failed = (status: 403 | 409 | 503, error: string) =>
      removalPage(c, config, [error], status);
    if (!csrfMatches(session, body.csrf))
      return failed(
        403,
        'Your session changed while this page was open, so nothing was removed. Try again.',
      );
    const { id } = c.req.param();
    const deps = await createPublishDeps(c.env, config, {
      origin: config.site.origin,
      cache: edgeCache(),
    });
    const outcome = await removeAccount(
      c.env.DB,
      deps,
      // No account has the version -1.
      { id, version: /^\d{1,9}$/.test(field(body.version)) ? Number(body.version) : -1 },
      { actorId: session.account.id, region: requestRegion(c) },
    );
    switch (outcome.status) {
      case 'not-admin':
        return notAllowed(c, config, { withMenu: false });
      case 'conflict':
        return failed(
          409,
          'Someone else changed this account while you had it open, so nothing was removed. Check the account as it is now, then try again.',
        );
      case 'only-admin':
        return failed(409, ONLY_ADMIN);
      case 'busy':
        return failed(
          503,
          'The site is very busy right now, so nothing was removed. Try again in a moment.',
        );
    }
    if (id === session.account.id) {
      await endSession(c, session);
      return c.redirect('/', 303);
    }
    if (outcome.waiting.length)
      return page(
        c,
        renderMessage(await appContext(c, config), {
          title: 'The account is removed',
          path: c.req.path,
          paragraphs: [
            'Some pages still show the old name. The site updates them automatically, usually within an hour.',
            html`<a href="${ACCOUNTS_PATH}">Back to the accounts</a>`,
          ],
        }),
      );
    return c.redirect(accountPath(id), 303);
  });
}

const ONLY_ADMIN =
  'This is the only active admin, and the site always needs one. Make someone else an admin first.';

/** Asks an admin once more before the removal. An account that is removed already has only its page. */
async function removalPage(
  c: AppCtx,
  config: GazetteerConfig,
  errors: readonly string[] = [],
  status: 200 | 403 | 409 | 503 = 200,
) {
  const id = c.req.param('id') ?? '';
  const account = await new D1AccountAdmin(c.env.DB).find(id);
  if (!account) return c.notFound();
  if (account.removedAt !== null) return c.redirect(accountPath(id), 303);
  const isSelf = c.get('session')?.account.id === id;
  return page(
    c,
    renderRemoveAccount(await appContext(c, config), { account, isSelf, errors }),
    status,
  );
}

/** The list of accounts. `errors` say why a button in the list of added people did nothing. */
export async function accountsPage(
  c: AppCtx,
  config: GazetteerConfig,
  errors: readonly string[] = [],
  status: 200 | 403 | 429 | 503 = 200,
) {
  const accounts = new D1AccountAdmin(c.env.DB);
  const asked = c.req.query('page') ?? '';
  const number = /^[1-9]\d{0,5}$/.test(asked) ? Number(asked) : 1;
  const [added, staff, others, changes] = await Promise.all([
    number === 1 ? new D1AddedAccounts(c.env.DB).list() : [],
    number === 1 ? accounts.listStaff() : [],
    // One more than fits, to know if another page follows.
    accounts.listOthers(ACCOUNTS_PER_PAGE + 1, (number - 1) * ACCOUNTS_PER_PAGE),
    number === 1 ? accounts.listChanges(RECENT_CHANGES + 1) : [],
  ]);
  return page(
    c,
    renderAccounts(await appContext(c, config), {
      added,
      staff,
      others: others.slice(0, ACCOUNTS_PER_PAGE),
      ...latest(changes, RECENT_CHANGES),
      page: number,
      hasNext: others.length > ACCOUNTS_PER_PAGE,
      errors,
    }),
    status,
  );
}

/** Runs one of the two forms on the page of an account. */
async function changeAccount(
  c: AppCtx,
  config: GazetteerConfig,
  body: Record<string, unknown>,
  input: { trustLevel: string } | { status: string },
) {
  const id = c.req.param('id') ?? '';
  const sent = { input, reason: field(body.reason), version: field(body.version) };
  const session = c.get('session');
  // Someone who is signed out gets back only what the form held, and nothing about the account.
  if (!session)
    return page(
      c,
      renderUnsavedAccountForm(await appContext(c, config), {
        id,
        ...sent,
        errors: [
          'You’re signed out. Your text is still here. Sign in from another tab or window, then come back. Press the button once to refresh this form, then press it again to save your change.',
        ],
      }),
      401,
    );

  const accounts = new D1AccountAdmin(c.env.DB);
  const show = async (status: 403 | 409 | 422, errors: string[]) =>
    (await accountPage(c, config, id, { ...sent, errors }, status)) ?? c.notFound();
  const conflict = async () => {
    const now = await accounts.find(id);
    // The form carries the current version now, so a second save goes through. After any other
    // problem it keeps its own, so a change in between is still noticed.
    sent.version = String(now?.version ?? '');
    return show(409, [
      'Someone else changed this account while you had it open. Your text is still here. Check the account as it is now, then save again.',
    ]);
  };

  if (!csrfMatches(session, body.csrf))
    return show(403, [
      'Your session changed while this page was open. Check your text, then save again.',
    ]);
  const account = await accounts.find(id);
  if (!account) return c.notFound();
  // The page says that the account is removed, and has no form.
  if (account.removedAt !== null) return show(409, []);
  if (sent.version !== String(account.version)) return conflict();
  const checked = checkAccountEdit(account, input, sent.reason);
  if (!checked.ok) return show(422, checked.errors);
  const outcome = await accounts.change(account, checked.edit, {
    actorId: session.account.id,
    reason: checked.reason,
    region: requestRegion(c),
    now: new Date(),
    newId: () => crypto.randomUUID(),
  });
  if (outcome === 'not-admin') return notAllowed(c, config, { withMenu: false });
  if (outcome === 'conflict') return conflict();
  if (outcome === 'only-admin') return show(409, [ONLY_ADMIN]);
  // An admin who gave up their own role can no longer open the page of the account.
  return c.redirect(id === session.account.id ? '/account' : accountPath(id), 303);
}

/** The page of one account, or null if there is none. `sent` is a form with a problem. */
async function accountPage(
  c: AppCtx,
  config: GazetteerConfig,
  id: string,
  sent?: SentAccountForm,
  status: 200 | 403 | 409 | 422 = 200,
) {
  const accounts = new D1AccountAdmin(c.env.DB);
  const [account, changes, names] = await Promise.all([
    accounts.find(id),
    accounts.listChanges(CHANGES_OF_ACCOUNT + 1, id),
    accounts.listNames(NAMES_OF_ACCOUNT + 1, id),
  ]);
  if (!account) return null;
  const shown = sent && withoutOpposite(sent, account);
  const view = {
    account,
    ...latest(changes, CHANGES_OF_ACCOUNT),
    names: names.slice(0, NAMES_OF_ACCOUNT),
    hasOlderNames: names.length > NAMES_OF_ACCOUNT,
    isSelf: c.get('session')?.account.id === id,
    ...(shown ? { sent: shown } : {}),
  };
  return page(c, renderAccountAdmin(await appContext(c, config), view), status);
}

/**
 * The page offers only the opposite of the current status. If the account already has the
 * status that this admin asked for, because someone else was faster, the form that comes back
 * would do the opposite. It is then a new form: with the reason still in it, one more press
 * would undo the change.
 */
function withoutOpposite(sent: SentAccountForm, account: AccountDetails): SentAccountForm {
  if (!('status' in sent.input) || sent.input.status !== account.status) return sent;
  return {
    input: sent.input,
    reason: '',
    version: String(account.version),
    errors: [
      account.status === 'suspended'
        ? 'Someone else already suspended this account, so there’s nothing left to do.'
        : 'Someone else already lifted the suspension, so there’s nothing left to do.',
    ],
  };
}

/** The changes that fit. The list has one more if older ones exist. */
function latest(changes: readonly AccountChange[], limit: number) {
  return { changes: changes.slice(0, limit), hasOlderChanges: changes.length > limit };
}

/** For someone who isn't an active admin, or who stopped being one a moment ago. */
export async function notAllowed(
  c: AppCtx,
  config: GazetteerConfig,
  options?: { withMenu: boolean },
) {
  return page(
    c,
    renderMessage(await appContext(c, config, options), {
      title: 'Only admins can change this',
      path: c.req.path,
      paragraphs: ['Roles decide who controls the site, so only an admin can change them.'],
    }),
    403,
  );
}
