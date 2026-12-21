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

/** The first path segments of the dynamic pages. */
const APP_PREFIXES = ['/edit', '/login', '/logout', '/account', '/admin'];

export function isAppPath(path: string): boolean {
  return APP_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

export function applySecurityHeaders(headers: Headers, url: URL): void {
  const app = isAppPath(url.pathname);
  headers.set('content-security-policy', contentSecurityPolicy(url.origin));
  headers.set('x-content-type-options', 'nosniff');
  // Sign-in links carry a token in the URL, so the dynamic pages send no referrer to other
  // sites. Not `no-referrer`: with it, browsers send `Origin: null` with form posts.
  headers.set('referrer-policy', app ? 'same-origin' : 'strict-origin-when-cross-origin');
  headers.set('x-frame-options', 'DENY');
  headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=()');
}
