# 0001: Build our own engine on Cloudflare

Status: Accepted, 2026-12-19

## Situation

We want a local wiki that people browse by place, that is fast and well tested, and that we can change freely. We evaluated MediaWiki, Wiki.js 3 and LocalWiki. See [references.md](../references.md).

## Decision

We build our own engine in TypeScript on Cloudflare Workers, with D1, R2 and the Cache API.

## Reasons

- MediaWiki is the most proven option, but it is large and complex and it and its server-side extensions are PHP, and we do not want to run PHP.
- Wiki.js 3 is a new rewrite, custom features probably need a fork under AGPL, and its navigation is a folder tree.
- LocalWiki's navigation did poorly in hands-on testing, and navigation is the main product problem.

## Consequences

- MediaWiki's anti-abuse tools (recent changes, rollback, patrolling and rate limits) do not come with our engine. We study its design to build our own.
- We do not aim for features at Wikipedia scale, such as Lua templates or wikitext compatibility.
- Content stays portable as Markdown with frontmatter, so a move away from Cloudflare needs a new server package, not a content migration.
