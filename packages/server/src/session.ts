import type { GazetteerConfig, RelyingParty } from '@local-gazetteer/core';
import { relyingPartyOf, renewedSessionEnd, sessionEnd } from '@local-gazetteer/core';
import type { AppContext } from '@local-gazetteer/render';
import { MODERATION_PATH } from '@local-gazetteer/render';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Account, Session } from './accounts.js';
import { D1AccountRepository, mayReview, randomToken, sha256Hex } from './accounts.js';
import { loadAssets } from './deps.js';
import type { Env } from './env.js';
import type { LinkNetwork } from './link-fetcher.js';
import type { Mailer } from './mail.js';
import { DevMailbox, isLocalHostname } from './mail.js';
import { moderationFor } from './moderation.js';
import type { PhotoForm } from './photo-form.js';

/** Options an instance passes to `createWorker`. */
export interface WorkerOptions {
  /**
   * Builds the mailer that sends sign-in links. Without one, sign-in by email is off,
   * except on a local development server, which keeps mail in its development mailbox.
   */
  mailer?: (env: Env) => Mailer | null;
  /**
   * How the scheduled job reaches other sites, to check the links to them. Default: the internet,
   * except on a local development server, which checks nothing.
   */
  linkNetwork?: LinkNetwork;
}

export interface AppVariables {
  /** The visitor's session. Null when signed out. Set by `loadSession`. */
  session: Session | null;
  /** The form of an upload, once something read it. See `photoFormOf`. */
  photoForm?: Promise<PhotoForm>;
  /** What the visitor should know before they fill in the form of this page. See `editGate`. */
  notice?: string;
}

export type AppEnv = { Bindings: Env; Variables: AppVariables };
export type AppCtx = Context<AppEnv>;

/**
 * The session cookie, or the one that ties a passkey challenge to a browser. It uses the
 * `__Host-` prefix, which the browser accepts only with `Secure`, path `/` and no domain. Only a
 * local development server on plain HTTP, for example one reached from a phone on the LAN, uses a
 * name without the prefix. A public server reached over plain HTTP still sets the secure cookie,
 * which the browser refuses, so nobody signs in without HTTPS.
 */
export function cookieFor(
  c: AppCtx,
  name: 'session' | 'passkey' = 'session',
): { name: string; secure: boolean } {
  return new URL(c.req.url).protocol === 'http:' && isLocalDev(c)
    ? { name, secure: false }
    : { name: `__Host-${name}`, secure: true };
}

/** The database did not say whose session a cookie belongs to. The cause is its error. */
export class SessionUnavailableError extends Error {}

/**
 * Reads the session cookie and looks up the session. If the lookup fails, the request ends: a
 * visitor who may be signed in is neither signed in nor signed out, so no route can answer.
 *
 * After the route, it renews the session (decision 0021). Every path that uses this must send
 * `no-store`, because the answer can carry the session cookie.
 */
export const loadSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  const [token, cookieEnd] = (getCookie(c, cookieFor(c).name) ?? '').split('.');
  let session: Session | null;
  try {
    session = token
      ? await new D1AccountRepository(c.env.DB).findSession(await sha256Hex(token), new Date())
      : null;
  } catch (cause) {
    throw new SessionUnavailableError('The session cannot be read', { cause });
  }
  c.set('session', session);
  await next();
  // After a failure, the next request that works renews the session.
  if (token && session && !c.error) await renewSession(c, session, token, cookieEnd);
};

/**
 * Extends the session if that is due, and sends the cookie again if the browser's one does not
 * end with the session. That is so after a renewal, also one whose answer never arrived, and for
 * a cookie from before cookies said when they end. This runs after the route, so a sign-out
 * that happened meanwhile counts, and a cookie that the route set or deleted stays as it is.
 * A failure is only logged, because the route has done its work.
 */
async function renewSession(
  c: AppCtx,
  session: Session,
  token: string,
  cookieEnd: string | undefined,
): Promise<void> {
  const now = new Date();
  const end = renewedSessionEnd(session, now);
  if (end === null && cookieEnd === inSeconds(session.expiresAt)) return;
  const { name } = cookieFor(c);
  if (c.res.headers.getSetCookie().some((cookie) => cookie.startsWith(`${name}=`))) return;
  try {
    const current = await new D1AccountRepository(c.env.DB).renewSession(session, end, now);
    if (current !== null) setSessionCookie(c, token, current, now);
  } catch (error) {
    console.error('renewing a session failed', error);
  }
}

/** A time as whole seconds, rounded down, as the session cookie holds it. */
const inSeconds = (iso: string) => String(Math.floor(Date.parse(iso) / 1000));

/**
 * Sends the session cookie: the token, a dot and the time when the cookie ends. A browser never
 * says how long it keeps a cookie, so the value does. Only `renewSession` reads that time, and
 * whether a session is valid depends on its row alone.
 */
function setSessionCookie(c: AppCtx, token: string, end: string, now: Date): void {
  const cookie = cookieFor(c);
  setCookie(c, cookie.name, `${token}.${inSeconds(end)}`, {
    httpOnly: true,
    secure: cookie.secure,
    sameSite: 'Lax',
    path: '/',
    maxAge: Math.floor((Date.parse(end) - now.getTime()) / 1000),
  });
}

/**
 * CSRF protection, first layer: a request that changes state must come from a page on
 * this site. Browsers send `Origin` with every POST. Some send `Origin: null`, for example
 * from a page with a strict referrer policy. Then `Sec-Fetch-Site` must say `same-origin`.
 * A request with neither is refused.
 */
export const requireSameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method === 'GET' || c.req.method === 'HEAD') return next();
  if (!isSameOrigin(c))
    return c.text('This request didn’t come from a page on this site.', 403, {
      'cache-control': 'no-store',
    });
  return next();
};

/** True if the request says that it comes from a page on this site. See `requireSameOrigin`. */
export function isSameOrigin(c: AppCtx): boolean {
  const origin = c.req.header('origin');
  return origin && origin !== 'null'
    ? origin === new URL(c.req.url).origin
    : c.req.header('sec-fetch-site') === 'same-origin';
}

/**
 * CSRF protection, second layer: every form that changes state carries the session's
 * token. A form from before a sign-in, or from another session, does not match.
 */
export function csrfMatches(session: Session, token: unknown): boolean {
  return typeof token === 'string' && token.length > 0 && token === session.csrfToken;
}

/** Signs the browser in. False, with nothing changed, if the account is suspended. */
export async function startSession(c: AppCtx, account: Account): Promise<boolean> {
  const token = randomToken();
  const now = new Date();
  const end = sessionEnd(now, now);
  const created = await new D1AccountRepository(c.env.DB).createSession({
    idHash: await sha256Hex(token),
    accountId: account.id,
    csrfToken: randomToken(),
    createdAt: now.toISOString(),
    expiresAt: end,
    // A new sign-in replaces the browser's old session.
    replacesIdHash: c.get('session')?.idHash,
  });
  if (!created) return false;
  setSessionCookie(c, token, end, now);
  return true;
}

export async function endSession(c: AppCtx, session: Session): Promise<void> {
  await new D1AccountRepository(c.env.DB).deleteSession(session.idHash);
  const cookie = cookieFor(c);
  deleteCookie(c, cookie.name, { path: '/', secure: cookie.secure });
}

/**
 * True on a local development server: `LOCAL_DEV` is set and the request came to a local
 * host name. Both are needed, so setting the variable in production by mistake does not
 * open the development mailbox to the internet.
 */
export function isLocalDev(c: AppCtx): boolean {
  return c.env.LOCAL_DEV === 'true' && isLocalHostname(new URL(c.req.url).hostname);
}

/** The instance's mailer, or on a development server the development mailbox. */
export function resolveMailer(c: AppCtx, options: WorkerOptions): Mailer | null {
  const mailer = options.mailer?.(c.env) ?? null;
  if (mailer) return mailer;
  return isLocalDev(c) ? new DevMailbox(c.env.CONTENT) : null;
}

/**
 * The origin for links in email. Production uses the configured origin, never the
 * request's Host header. A development server uses the address the developer opened.
 */
export function linkOrigin(c: AppCtx, config: GazetteerConfig): string {
  return isLocalDev(c) ? new URL(c.req.url).origin : config.site.origin;
}

/**
 * The site as WebAuthn knows it, or null if passkeys cannot work at the address of this request.
 * Production takes only the configured origin, because a passkey belongs to one host name for
 * good. A development server uses the address the developer opened, if browsers allow it there.
 */
export function relyingParty(c: AppCtx, config: GazetteerConfig): RelyingParty | null {
  const { origin } = new URL(c.req.url);
  return origin === linkOrigin(c, config) ? relyingPartyOf(origin) : null;
}

/** The visitor's region from Cloudflare, such as "US-XX", or null. Never the IP address. */
export function requestRegion(c: AppCtx): string | null {
  const cf = c.req.raw.cf as { country?: unknown; regionCode?: unknown } | undefined;
  const { country, regionCode } = cf ?? {};
  // Cloudflare can send an empty text for what it doesn't know.
  return typeof country === 'string' && country && typeof regionCode === 'string' && regionCode
    ? `${country}-${regionCode}`
    : null;
}

/**
 * What the templates need. The pages under `/admin` also get their menu, from the role that the
 * account had when the request began. `withMenu` is false if the account lost that role since.
 */
export async function appContext(
  c: AppCtx,
  config: GazetteerConfig,
  { withMenu = true } = {},
): Promise<AppContext> {
  const session = c.get('session');
  const notice = c.get('notice');
  const inModeration = `${c.req.path}/`.startsWith(`${MODERATION_PATH}/`);
  const moderation =
    session && inModeration && withMenu
      ? await moderationFor(c.env.DB, config, session.account)
      : null;
  return {
    config,
    assets: await loadAssets(c.env),
    account: session
      ? {
          displayName: session.account.displayName,
          canReview: mayReview(session.account),
        }
      : null,
    csrfToken: session?.csrfToken ?? null,
    ...(moderation ? { moderation } : {}),
    ...(notice === undefined ? {} : { notice }),
  };
}

/** A dynamic page. It is for one visitor at one moment, so no cache keeps it. */
export function page(
  c: AppCtx,
  html: string,
  status: 200 | 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503 = 200,
) {
  return c.html(html, status, { 'cache-control': 'no-store' });
}

/** Sends a signed-out visitor to sign in, then back to this page or to `next`. */
export function redirectToSignIn(c: AppCtx, next?: string) {
  const url = new URL(c.req.url);
  return c.redirect(`/login?next=${encodeURIComponent(next ?? url.pathname + url.search)}`, 303);
}
