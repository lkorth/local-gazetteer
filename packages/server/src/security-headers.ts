/**
 * Headers for every response. Reading pages run no JavaScript at all, so their policy
 * allows no scripts.
 */
export const READING_CSP = [
  "default-src 'self'",
  "script-src 'none'",
  "style-src 'self'",
  // Only this site's images. Markdown drops images from other sites (see core markdown.ts).
  "img-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * The policy for the dynamic pages: sign-in, the editor, history and review. They may load
 * the editor script, which is a hashed file under /assets. Nothing inline runs.
 */
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** The first path segments of the dynamic pages. */
const APP_PREFIXES = ['/edit', '/login', '/logout', '/account', '/admin'];

export function isAppPath(path: string): boolean {
  return APP_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

export function applySecurityHeaders(headers: Headers, path = '/'): void {
  const app = isAppPath(path);
  headers.set('content-security-policy', app ? APP_CSP : READING_CSP);
  headers.set('x-content-type-options', 'nosniff');
  // Sign-in links carry a token in the URL, so the dynamic pages send no referrer to other
  // sites. Not `no-referrer`: with it, browsers send `Origin: null` with form posts.
  headers.set('referrer-policy', app ? 'same-origin' : 'strict-origin-when-cross-origin');
  headers.set('x-frame-options', 'DENY');
  headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=()');
}
