# Security and abuse prevention

This document describes how Local Gazetteer keeps out spam and attacks, and the security rules that every change follows.

## Defenses

- Reading is open to everyone and served from the cache.
- Trust levels: the first edits of a new account wait for review. After `moderation.editsUntilTrusted` published edits, the account becomes trusted. A suspended account cannot edit. The rules are in `packages/core/src/moderation.ts`.
- `/recent` lists every published change.

The demo seed contains two edits by a new account in the `pending` state.

## Rules for every change

### Content

- All Markdown goes through `renderMarkdown` in `core`. Raw HTML in Markdown is dropped before the sanitizer runs. The sanitizer then removes anything that `SANITIZE_SCHEMA` does not allow.
- Links to other sites get `rel="nofollow ugc noopener"`.
- Images from other sites are removed, and only their alt text stays. A remote image lets anyone who can edit log the IP address of every reader, and the remote server can change the image after review. The reading policy allows `img-src 'self'` only.
- Templates escape every value. `raw()` is only for sanitizer output.
- Frontmatter YAML refuses aliases, which blocks "billion laughs" attacks.

### HTTP

- Reading pages run no JavaScript and send a strict Content Security Policy with `script-src 'none'` (`packages/server/src/security-headers.ts`).
- Every response sends `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, a strict `Referrer-Policy` and a `Permissions-Policy`.
- Redirects go only to a canonical path that the server builds. The request path is never echoed into a `Location` header, so `//other.example/` cannot redirect to another site.
- API answers and errors send `Cache-Control: no-store`.
- Every request that changes state needs CSRF protection. Cookies use `SameSite`, `Secure` and `HttpOnly`.

### Data

- No personal data in URLs or logs. Store the visitor's region at signup, never the IP address, unless the abuse process needs it.
- Every privileged action goes to `audit_log`.
- Revisions are append-only. D1 triggers refuse deletes and changes to revision content.

### Secrets

- The cache purge token (`CF_PURGE_TOKEN`) is set with `wrangler secret put`. Give it only the Cache Purge permission for one zone.

## Reporting a vulnerability

Open a [private security advisory on the repository](https://github.com/lkorth/local-gazetteer/security/advisories/new). Do not open a public issue.
