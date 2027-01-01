import { REPORT_PATH } from '@local-gazetteer/core';
import { PASSKEYS_PATH, PASSKEY_OFFER_PATH, PASSKEY_SIGN_IN_PATH } from '@local-gazetteer/render';

/**
 * The Content Security Policy of every page. Scripts may come only from this site's
 * `/assets/` path, where the hashed reader and editor scripts live (decision 0009). Nothing
 * inline runs. A path in a policy needs a full origin, so the policy is built per request
 * from the origin the page was served from. That origin is the one the browser loaded, so
 * a request cannot name another site here.
 */
export function contentSecurityPolicy(origin: string): string {
  return [
    "default-src 'self'",
    `script-src ${origin}/assets/`,
    "style-src 'self'",
    // Only this site's images. Markdown drops images from other sites (see core markdown.ts).
    "img-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * The policy of a picture that someone opens at its own address. Whatever is in the file, it cannot
 * run a script or load anything (decision 0024).
 */
const PICTURE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/** The first path segments of the dynamic pages. */
const APP_PREFIXES = ['/edit', '/login', '/logout', '/account', '/admin', REPORT_PATH];

export function isAppPath(path: string): boolean {
  return APP_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * The browser features that a page may use. Passkeys work only where a page has a form for them:
 * the sign-in page uses one, and the account page and the offer after a sign-in add one (decision
 * 0019). The page of a sign-in link only looks if the browser has WebAuthn, which needs no
 * permission.
 */
function permissionsPolicy(path: string): string {
  const allow = (condition: boolean) => (condition ? '(self)' : '()');
  return [
    'camera=()',
    'microphone=()',
    'geolocation=()',
    `publickey-credentials-get=${allow(['/login', PASSKEY_SIGN_IN_PATH].includes(path))}`,
    `publickey-credentials-create=${allow(ADD_PASSKEY_PATHS.includes(path))}`,
  ].join(', ');
}

/** The routes that answer with the account page or the offer, some of them only after a problem. */
const ADD_PASSKEY_PATHS = [
  '/account',
  PASSKEYS_PATH,
  PASSKEY_OFFER_PATH,
  '/account/sign-out-others',
];

export function applySecurityHeaders(headers: Headers, url: URL): void {
  const app = isAppPath(url.pathname);
  const isPicture = headers.get('content-type')?.startsWith('image/') === true;
  headers.set(
    'content-security-policy',
    isPicture ? PICTURE_POLICY : contentSecurityPolicy(url.origin),
  );
  headers.set('x-content-type-options', 'nosniff');
  // Sign-in links carry a token in the URL, so the dynamic pages send no referrer to other
  // sites. Not `no-referrer`: with it, browsers send `Origin: null` with form posts.
  headers.set('referrer-policy', app ? 'same-origin' : 'strict-origin-when-cross-origin');
  headers.set('x-frame-options', 'DENY');
  headers.set('permissions-policy', permissionsPolicy(url.pathname));
}
