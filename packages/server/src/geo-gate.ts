import type { GazetteerConfig, VisitorLocation } from '@local-gazetteer/core';
import {
  RATE_LIMITS,
  REPORT_PATH,
  isInside,
  limitLabel,
  mayEditFrom,
  parseLocation,
  safeNextPath,
  tokenState,
} from '@local-gazetteer/core';
import type { AppContext } from '@local-gazetteer/render';
import {
  ACCOUNTS_PATH,
  NAME_PATH,
  NEW_ANSWER_PATH,
  NEW_PHOTO_PATH,
  NEW_QUESTION_PATH,
  OWN_ANSWERS_PATH,
  OWN_PHOTOS_PATH,
  OWN_QUESTIONS_PATH,
  PASSKEYS_PATH,
  PASSKEY_OFFER_PATH,
  PASSKEY_SIGN_IN_PATH,
  editAdvice,
  editNotice,
  editRefusal,
  html,
  ifWrongPlace,
  newAccountNotice,
  newAccountRefusal,
  privacyPage,
  readRefusal,
  renderNameForm,
  renderMessage,
  renderPhotoForm,
  renderReadRefused,
  renderRefusedForm,
  renderVerify,
} from '@local-gazetteer/render';
import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { Session } from './accounts.js';
import { D1AccountRepository, sha256Hex } from './accounts.js';
import { D1AddedAccounts } from './added-accounts.js';
import { field } from './auth-routes.js';
import { loadAssets } from './deps.js';
import { editorAgain, isEditorForm } from './failure.js';
import { MAX_DISCARDED_BYTES, photoFormOf } from './photo-form.js';
import { answerAgain } from './answer-routes.js';
import { questionAgain } from './question-routes.js';
import { namedSearchEngine } from './search-engines.js';
import { isAppPath } from './security-headers.js';
import type { AppCtx, AppEnv } from './session.js';
import {
  isLocalDev,
  isSameOrigin,
  loadSession,
  page,
  relyingParty,
  requestRegion,
} from './session.js';

/** On a local development server, this cookie says where the visitor is, as "US" or "US-XX". */
export const LOCAL_LOCATION_COOKIE = 'local-location';

const NO_STORE = { 'cache-control': 'no-store' };
/** What an API client or a script gets in place of a page. */
const REFUSED = 'not_from_here';

let warnedAboutLocation = false;

/**
 * Where a request comes from, or null if nothing says so. Only Cloudflare says it, in
 * `request.cf`, which a client can't set. No header counts.
 *
 * On a local development server (`isLocalDev`, which is never true in production), everyone is
 * inside, except someone with the cookie. The place that wrangler reports there is made up or that
 * of the developer.
 */
export function visitorLocation(c: AppCtx): VisitorLocation | null {
  if (isLocalDev(c)) return parseLocation(getCookie(c, LOCAL_LOCATION_COOKIE) ?? '');
  const cf = c.req.raw.cf as { country?: unknown } | undefined;
  if (!cf) {
    if (!warnedAboutLocation)
      console.warn('request.cf is missing, so the limits by location let everyone in');
    warnedAboutLocation = true;
    return null;
  }
  return {
    country: typeof cf.country === 'string' ? cf.country : null,
    region: requestRegion(c),
  };
}

const isReading = (c: AppCtx) => c.req.method === 'GET' || c.req.method === 'HEAD';

/** A browser that shows a page, and not a script or a program. */
const wantsPage = (c: AppCtx) =>
  !c.req.path.startsWith('/api/') && (c.req.header('accept') ?? '').includes('text/html');

// Reading

/**
 * What answers from anywhere: signing in and out, the health check and robots.txt. The hashed
 * assets never reach the Worker. Nothing on this list may show content of the site. The one page
 * with content that answers too is the privacy page (`asksForPrivacyPage`). Every other route is
 * behind the limit without doing anything for it.
 */
const OPEN_TO_ALL = [
  '/login',
  '/login/verify',
  '/login/dev-mailbox',
  PASSKEY_SIGN_IN_PATH,
  `${PASSKEY_SIGN_IN_PATH}/options`,
  '/logout',
  '/api/health',
  '/robots.txt',
];

/**
 * Whether this asks for the privacy page, which answers from anywhere too (decision 0038). Only its
 * exact address counts, before anything decodes it, and only for reading. Every other spelling gets
 * the refusal, which links to the page. So nothing here has to know what another route makes of it.
 * The URL parser has resolved dot segments by then, for this check and for every route alike, so
 * `/elm-park/../privacy` is the privacy page and `/privacy/../elm-park` is not.
 */
function asksForPrivacyPage(c: AppCtx, privacyPath: string | undefined): boolean {
  return privacyPath !== undefined && isReading(c) && new URL(c.req.url).pathname === privacyPath;
}

/**
 * The limit on reading. It runs before any route, so it comes before the edge cache, D1 and R2,
 * and a refused request leaves nothing in them.
 *
 * Someone inside is let through without a look at their cookies. Outside, a named search engine
 * can read, and so can anyone who is signed in. What a signed-in person gets there says
 * `no-store`, so no offline copy keeps it.
 */
export function readGate(config: GazetteerConfig): MiddlewareHandler<AppEnv> {
  const limit = config.geoGate?.read;
  const privacyPath = privacyPage(config)?.path;
  return async (c, next) => {
    if (!limit || OPEN_TO_ALL.includes(c.req.path)) return next();
    // Before the location and the session, so the answer is the same for everyone and any cache may
    // keep it.
    if (asksForPrivacyPage(c, privacyPath)) return next();
    // Another cache between the reader and the Worker knows nothing about the limit.
    const enterPrivately = async () => {
      await next();
      const control = c.res.headers.get('cache-control') ?? 'private';
      c.header('cache-control', control.replace(/\bpublic\b/, 'private'));
    };
    if (isInside(limit, visitorLocation(c))) return enterPrivately();
    if (isReading(c)) {
      const engine = await namedSearchEngine(c, config, new Date());
      if (engine === 'yes') return enterPrivately();
      // A search engine drops a page that answers 403, and it comes back later after a 503.
      if (engine === 'unknown')
        return c.text('Try again later.', 503, { ...NO_STORE, 'retry-after': '3600' });
    }
    const enter = async () => {
      if (!c.get('session')) {
        c.res = await refuseReader(c, config, limitLabel(config, limit));
        return;
      }
      await next();
      c.header('cache-control', 'no-store');
    };
    // The dynamic pages have looked at the session already.
    if ((c.get('session') as Session | null | undefined) !== undefined) return enter();
    await loadSession(c, enter);
  };
}

/** The same answer for every address, so it doesn't tell what exists. */
async function refuseReader(c: AppCtx, config: GazetteerConfig, label: string) {
  if (!wantsPage(c)) return c.json({ error: REFUSED, message: readRefusal(label) }, 403, NO_STORE);
  // Someone whose session ended while they were writing.
  if (!isReading(c) && isAppPath(c.req.path) && isSameOrigin(c))
    return formAgain(c, config, {
      reason: readRefusal(label),
      advice: 'Sign in from another tab or window, then come back and send it again.',
      session: null,
    });
  const { path } = c.req;
  const next = isReading(c) ? path + new URL(c.req.url).search : '/';
  return page(
    c,
    renderReadRefused(await signedOutContext(c, config), {
      label,
      path,
      next: safeNextPath(next),
    }),
    403,
  );
}

// Editing

/** The forms that take back what someone gave: `<start>/<id>/<end>`. */
const TAKE_BACK = [
  [OWN_PHOTOS_PATH, 'delete'],
  [OWN_PHOTOS_PATH, 'withdraw'],
  [OWN_QUESTIONS_PATH, 'withdraw'],
  [OWN_ANSWERS_PATH, 'withdraw'],
] as const;

/**
 * What someone outside can always send: everything about signing in and the safety of the own
 * account, taking back what they gave, and a report, which adds nothing to the site. Every other form
 * is behind the limit, also one that a new route adds. A preview is allowed too, and a sign-in that
 * makes a new account is not.
 */
function isAllowedForm(path: string): boolean {
  return (
    path === '/login' ||
    ['/logout', PASSKEY_OFFER_PATH, '/account/sign-out-others', REPORT_PATH].includes(path) ||
    [PASSKEY_SIGN_IN_PATH, PASSKEYS_PATH].some((p) => `${path}/`.startsWith(`${p}/`)) ||
    TAKE_BACK.some(
      ([start, end]) =>
        path.startsWith(`${start}/`) &&
        path.endsWith(`/${end}`) &&
        !path.slice(start.length + 1, -end.length - 1).includes('/'),
    )
  );
}

/**
 * The limit on editing. It decides when the form is sent, and gives the form back with its text.
 * On the pages with a form, it leaves a notice for `appContext`, so that nobody writes in vain.
 * It runs after the session is loaded and the origin of the form is checked.
 */
export function editGate(config: GazetteerConfig): MiddlewareHandler<AppEnv> {
  const limit = config.geoGate?.edit;
  return async (c, next) => {
    const { path } = c.req;
    if (!limit || (isReading(c) && !isAppPath(path))) return next();
    const session = (c.get('session') as Session | null | undefined) ?? null;
    const location = visitorLocation(c);
    if (isInside(limit, location)) return next();
    const label = limitLabel(config, limit);

    // Whoever is signed in here, a new account belongs to someone else, so no role counts. Only an
    // address that an admin added gets one from outside (decision 0030).
    if (path === '/login/verify') {
      const form = isReading(c) ? { token: c.req.query('token') } : await c.req.parseBody();
      const email = await newAccountOf(c, field(form.token));
      if (email === null) return next();
      if (!isReading(c)) return refuseAccount(c, config, form, email, label);
      c.set('notice', newAccountNotice(label));
      return next();
    }
    if (path === '/login') c.set('notice', newAccountNotice(label));
    if (mayEditFrom(limit, location, session?.account.trustLevel ?? null)) return next();
    if (session && hasEditForm(path)) c.set('notice', editNotice(label, !isWithoutPreview(path)));
    if (isReading(c) || isAllowedForm(path)) return next();
    // These routes refuse anyone who is signed out, with words of their own.
    if (!session && (isAppPath(path) || path.startsWith('/api/pages/'))) return next();
    // Anything else than "publish" is a preview, as the route decides it.
    if (isEditorForm(c) && field((await c.req.parseBody()).action) !== 'publish') return next();

    if (!wantsPage(c))
      return c.json({ error: REFUSED, message: editRefusal(label) }, 403, NO_STORE);
    if (session && (path === NEW_QUESTION_PATH || path === NEW_ANSWER_PATH)) {
      // The error above the form says the same as the notice.
      c.set('notice', undefined);
      const [what, formOf] =
        path === NEW_QUESTION_PATH ? ['question', questionAgain] : ['answer', answerAgain];
      const error = `${editRefusal(label)} Your ${what} isn’t saved, but your text is still here. ${editAdvice(label)}`;
      const again = await formOf(c, config, error);
      if (again) return again;
    }
    return formAgain(c, config, {
      reason: editRefusal(label),
      advice: editAdvice(label),
      session,
    });
  };
}

/** The forms outside the editor. None of them has a preview. */
const WITHOUT_PREVIEW: readonly string[] = [
  NAME_PATH,
  NEW_PHOTO_PATH,
  NEW_QUESTION_PATH,
  NEW_ANSWER_PATH,
];

const isWithoutPreview = (path: string) =>
  WITHOUT_PREVIEW.includes(path) ||
  (path.startsWith(`${OWN_PHOTOS_PATH}/`) && path.endsWith('/correct'));

/** The pages where someone writes for the site. */
function hasEditForm(path: string): boolean {
  return (
    (`${path}/`.startsWith('/edit/') && !/^\/edit\/.+\/(?:history$|revisions\/)/.test(path)) ||
    isWithoutPreview(path)
  );
}

/**
 * Whether anyone at this place can make an account. No role counts, as for the link itself. If this
 * is false, only an address that an admin added can become an account (`D1AddedAccounts`).
 */
export function takesNewAccounts(c: AppCtx, config: GazetteerConfig): boolean {
  const limit = config.geoGate?.edit;
  return !limit || isInside(limit, visitorLocation(c));
}

/**
 * The address of a sign-in link that would make an account, or null. An address that an admin added
 * isn't new in this sense, because it may become an account from anywhere. The route checks that
 * again in the transaction that makes the account.
 */
async function newAccountOf(c: AppCtx, token: string): Promise<string | null> {
  if (!token) return null;
  const accounts = new D1AccountRepository(c.env.DB);
  const record = await accounts.findSignInToken(await sha256Hex(token));
  if (!record || tokenState(record, new Date()) !== 'valid') return null;
  if (await accounts.findByEmail(record.email)) return null;
  return (await new D1AddedAccounts(c.env.DB).findByEmail(record.email)) ? null : record.email;
}

/** The link is not used up, so it works again from inside. */
async function refuseAccount(
  c: AppCtx,
  config: GazetteerConfig,
  form: Record<string, unknown>,
  email: string,
  label: string,
) {
  return page(
    c,
    renderVerify(await signedOutContext(c, config), {
      token: field(form.token),
      next: safeNextPath(field(form.next)),
      newAccount: true,
      email,
      displayName: field(form.display_name),
      errors: [newAccountRefusal(label)],
      passkeys: relyingParty(c, config) !== null,
    }),
    403,
  );
}

/**
 * For someone outside whose address an admin removed at the moment when they made the account. The
 * link is used up by then.
 */
export async function removedMeanwhile(c: AppCtx, config: GazetteerConfig) {
  const label = limitLabel(config, config.geoGate?.edit ?? {});
  return page(
    c,
    renderMessage(await signedOutContext(c, config), {
      title: 'Your account wasn’t created',
      path: '/login/verify',
      paragraphs: [
        newAccountNotice(label),
        html`${ifWrongPlace(label)}, and then <a href="/login">ask for a new link</a>.`,
      ],
    }),
    403,
  );
}

// Both

/** Nothing here reads the database, so the page shows only what the person sent. */
async function signedOutContext(c: AppCtx, config: GazetteerConfig): Promise<AppContext> {
  return { config, assets: await loadAssets(c.env), account: null, csrfToken: null };
}

/**
 * Forms whose fields can't be sent a second time, or hold something that no page should repeat,
 * such as the address in a search for an account.
 */
const isRepeated = (path: string) =>
  ![ACCOUNTS_PATH, PASSKEY_OFFER_PATH, '/account/sign-out-others'].includes(path) &&
  !`${path}/`.startsWith(`${PASSKEYS_PATH}/`);

/** The answer to a refused form: the form again, with everything that the person typed. */
async function formAgain(
  c: AppCtx,
  config: GazetteerConfig,
  { reason, advice, session }: { reason: string; advice: string; session: Session | null },
) {
  const ctx = await signedOutContext(c, config);
  const { path } = c.req;
  if (path === NEW_PHOTO_PATH) {
    const { fields, csrf, discardRest } = await photoFormOf(c);
    await (session ? discardRest(MAX_DISCARDED_BYTES) : discardRest());
    const errors = [`${reason} The photo isn’t saved, but your text is still here. ${advice}`];
    const isOn = c.env.IMAGES !== undefined;
    return page(c, renderPhotoForm({ ...ctx, csrfToken: csrf }, { isOn, fields, errors }), 403);
  }
  // Only the dynamic pages have forms, and only there the app has checked the origin and the size.
  const form = isAppPath(path) ? await c.req.parseBody({ all: true }).catch(() => ({})) : {};
  const sent = Object.entries(form).flatMap(([name, value]) =>
    [value].flat().map((one): [string, string] => [name, field(one)]),
  );
  const fields = Object.fromEntries(sent);
  if (isEditorForm(c))
    return page(
      c,
      editorAgain(ctx, path.slice('/edit/'.length), fields, {
        takesPhotos: c.env.IMAGES !== undefined,
        error: `${reason} Nothing was published, but your text is still here. ${advice} Until then, the menus offer only what you chose.`,
      }),
      403,
    );
  if (path === NAME_PATH && session)
    return page(
      c,
      renderNameForm(
        { ...ctx, csrfToken: field(fields.csrf) },
        {
          displayName: session.account.displayName,
          changesPerDay: RATE_LIMITS.nameChange.requests,
          typedName: field(fields.display_name),
          errors: [`${reason} Your display name hasn’t changed. ${advice}`],
        },
      ),
      403,
    );
  return page(
    c,
    renderRefusedForm(ctx, {
      path,
      reason: `${reason} ${advice}`,
      sent: isRepeated(path) ? sent : [],
      ...(session ? {} : { signInNext: '/account' }),
    }),
    403,
  );
}
