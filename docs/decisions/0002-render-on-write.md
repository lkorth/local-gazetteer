# 0002: Render static pages on write

Status: Accepted, 2026-12-19

## Situation

Readers far outnumber editors. Pages must be fast, cheap to serve, and readable without JavaScript.

## Decision

When an edit is published, the Worker renders the affected pages to HTML at once and stores them in R2. The read path serves those files and never renders or queries the database. `planRender` in `core` decides which pages an edit affects.

## Options we did not take

- Render on every request: simple, but every page view costs CPU time and a database query.
- Rebuild the whole site with a static site generator on each edit: a rebuild takes minutes and runs into build limits, and its cost grows with the number of pages.

## Consequences

- An edit costs a little more, because it renders several pages. The cost grows with the number of affected pages, not the size of the site.
- Every page or listing that shows data from other pages must be in `planRender`. Otherwise it goes stale. Tests cover each case.
- A theme or configuration change needs a full rebuild (`rebuildAll`).
- Editing needs the Workers Paid plan, because rendering takes more than the Free plan's 10 ms of CPU.
