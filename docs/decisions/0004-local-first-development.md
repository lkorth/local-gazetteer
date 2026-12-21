# 0004: The whole stack runs locally

Status: Accepted, 2026-12-19

## Situation

Contributors need to try the engine, browse realistic data and run every test without a Cloudflare account, a login or network access.

## Decision

- `pnpm dev` runs the Worker in workerd, the open-source Workers runtime, through `wrangler dev`. D1, R2 and the Cache API are simulated on disk under `.wrangler/state`.
- `pnpm reset` creates realistic demo data for the fictional locality of Anytown. The seed submits every revision through the production write path.
- Server tests run in workerd through `@cloudflare/vitest-plugin`. End-to-end tests start their own seeded server with separate state.
- No step of `dev`, `seed`, `test` or `e2e` uses remote resources. Wrangler telemetry is off.

## Consequences

- The local runtime is still workerd, not plain Node.js.
- The local Cache API covers one data center, so global tag purging is tested against a fake API client, not a real one.
