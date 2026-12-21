# 0006: Areas, with a wiki page for each

Status: Accepted, 2026-12-20. [Decision 0010](0010-vocabulary-as-data.md) replaces two parts: the list of areas moves from the configuration to D1, and area pages move from top-level slugs to the `areas/` prefix.

## Situation

The engine had one fixed level inside a locality, called "neighborhood". The code, the configuration, the frontmatter, the database and the URL (`/neighborhoods`) all used that name. That name does not fit every instance. A small village has no neighborhoods. A county has townships and villages, and a city can have wards. The text of each neighborhood was a one-line description in the configuration. Residents had no way to edit it, and each change needed a deploy.

## Decision

- The level is called an `area` everywhere in the engine. An instance can have no areas, and then the navigation and the home page leave them out.
- The instance names areas for readers with `labels` (for example "Neighborhoods" or "Wards").
- The instance sets the URL of the area pages with `areaPath`. The default is `areas`. Earlier values go in `formerAreaPaths`, so they stay reserved and redirect to the new path.
- Each area owns the page slug that equals its own slug. That page has `type: area`, and residents edit it like any other page. The area shows its text above the listing of the pages in the area. The configuration holds only the slug and the name, so the text lives in one place. For a new area, `rebuildAll` creates the page with only a title, and residents fill it in.
- The title of an area page is always the area's name. Editors cannot change it. To rename an area, change its name in the configuration. `rebuildAll` then publishes a new revision of the page with the new title, so the rename shows in the page history.
- Wiki links to an area's page, such as `[[Old Town]]`, redirect to the area.
- Areas do not nest for now. An area page cannot belong to another area.

## Options we did not take

- "District" as the name. It suggests an official, drawn boundary, and real localities have many districts that overlap (school, fire, voting). The name collides with pages about those districts.
- Areas only as pages, with no list in the configuration. It gives residents full control, but then any editor can create a new area. The instance keeps control of which areas exist, and residents write their text.
- A fixed `/areas` path. It is simpler, but residents of an instance know their areas as neighborhoods, wards or hollows. The instance can now use their word in the URL.
- A tree of areas. No instance needs it.

## Consequences

- The area path shares the root of the URL space with page slugs. `validateConfig` refuses an area path or an area slug that an engine route uses. `submitRevision` refuses a page with the area path as its slug. If a page already uses a new area path, `rebuildAll` refuses to start.
- `planRender` maps a change to an area's page to the area target, and to the area index, which shows the page's summary.
- The routing functions need the configuration, so they live on `Routes` in `packages/core/src/routes.ts`.
