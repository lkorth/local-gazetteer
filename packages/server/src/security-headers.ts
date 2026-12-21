/**
 * Headers for every response. Reading pages run no JavaScript at all, so their policy
 * allows no scripts. The map and editor will get their own, wider policy when they arrive.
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

export function applySecurityHeaders(headers: Headers): void {
  headers.set('content-security-policy', READING_CSP);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  headers.set('x-frame-options', 'DENY');
  headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=()');
}
