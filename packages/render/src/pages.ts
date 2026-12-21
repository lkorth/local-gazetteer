import type {
  AreaConfig,
  PageLink,
  PageRecord,
  PageSummary,
  PlaceType,
  PlaceTypeGroup,
  RecentChange,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  findGroup,
  findPlaceType,
  placeTypesOfGroup,
  pluralName,
  routesFor,
} from '@local-gazetteer/core';
import type { RenderContext, VocabularyContext } from './context.js';
import { formatDate } from './context.js';
import type { RawHtml } from './html.js';
import { html, raw } from './html.js';
import { renderLayout } from './layout.js';

export interface PageView {
  page: PageRecord;
  /** Sanitized HTML from `renderMarkdown`. */
  bodyHtml: string;
  backlinks: readonly PageLink[];
}

export function renderPage(ctx: VocabularyContext, view: PageView): string {
  const { page } = view;
  const routes = routesFor(ctx.config);
  const placeType = findPlaceType(ctx.vocabulary, page.placeType);
  const area = findEntry(ctx.config.areas, page.area);
  const body = html`<article class="page page--${page.type}">
<header class="page-header">
<h1>${page.title}</h1>
<p class="page-meta">
${placeType ? html`<a href="/types/${placeType.slug}">${placeType.name}</a>` : ''}
${area ? html`<span>in <a href="${routes.targetPath({ kind: 'area', slug: area.slug })}">${area.name}</a></span>` : ''}
</p>
${page.summary ? html`<p class="page-summary">${page.summary}</p>` : ''}
</header>
${page.location ? renderLocation(page.location) : ''}
${pageBody(view)}
${pageFooter(ctx, view)}
</article>`;
  return renderLayout(ctx, {
    title: page.title,
    description: page.summary,
    path: `/${page.slug}`,
    body,
    bodyClass: `type-${page.type}`,
  });
}

export interface HomeView {
  recent: readonly RecentChange[];
  pages: readonly PageSummary[];
}

export function renderHome(ctx: VocabularyContext, view: HomeView): string {
  const { config } = ctx;
  const routes = routesFor(config);
  const counts = placeCounts(ctx.vocabulary, view.pages);
  const groups = ctx.vocabulary.groups.filter((g) => counts.groups.has(g.slug));
  const body = html`<section class="home-intro">
<h1>${config.site.name}</h1>
${config.site.description ? html`<p>${config.site.description}</p>` : ''}
</section>
<section class="home-map" aria-label="Map" data-center="${config.map.center.lat},${config.map.center.lng}" data-zoom="${config.map.zoom}">
<p class="home-map__fallback">The interactive map is coming. Browse by place type${config.areas.length ? ` or ${config.labels.area.toLowerCase()}` : ''} below.</p>
</section>
<div class="home-columns">
<section>
<h2>Places</h2>
${
  groups.length
    ? html`<ul class="link-list">${groups.map((g) => html`<li>${countedLink(g, counts.groups)}</li>`)}</ul>`
    : html`<p class="empty">No places yet.</p>`
}
<p><a href="/types">All place types</a></p>
</section>
${
  config.areas.length
    ? html`<section>
<h2>${config.labels.areas}</h2>
<ul class="link-list">${config.areas.map((a) => html`<li><a href="${routes.targetPath({ kind: 'area', slug: a.slug })}">${a.name}</a></li>`)}</ul>
</section>`
    : ''
}
<section>
<h2>Recently edited</h2>
${recentList(ctx, view.recent)}
<p><a href="/recent">All recent changes</a></p>
</section>
</div>`;
  return renderLayout(ctx, { path: '/', body, bodyClass: 'home' });
}

export function renderRecent(ctx: RenderContext, recent: readonly RecentChange[]): string {
  const body = html`<h1>Recent changes</h1>${recentList(ctx, recent)}`;
  return renderLayout(ctx, { title: 'Recent changes', path: '/recent', body });
}

export function renderAreaIndex(ctx: RenderContext, pages: readonly PageSummary[]): string {
  const { labels, areas } = ctx.config;
  const routes = routesFor(ctx.config);
  const counts = countBy(pages, (p) => p.area);
  const summaries = new Map(
    pages.filter((p) => p.type === 'area' && p.summary).map((p) => [p.slug, p.summary]),
  );
  const body = html`<h1>${labels.areas}</h1>
<ul class="card-list">${areas.map((a) => {
    const description = summaries.get(a.slug);
    return html`<li><a href="${routes.targetPath({ kind: 'area', slug: a.slug })}">${a.name}</a> <span class="count">${counts.get(a.slug) ?? 0} pages</span>${description ? html`<p>${description}</p>` : ''}</li>`;
  })}</ul>`;
  return renderLayout(ctx, {
    title: labels.areas,
    path: routes.targetPath({ kind: 'area-index' }),
    body,
  });
}

export interface AreaView {
  area: AreaConfig;
  /** The pages in the area. */
  pages: readonly PageSummary[];
  /** The area's wiki page, if someone wrote one. */
  page?: PageView;
}

/**
 * An area: the text of its wiki page, followed by the listing of the pages in the area.
 * The page is missing only until the next `rebuildAll` creates it.
 */
export function renderArea(ctx: RenderContext, view: AreaView): string {
  const { area, page } = view;
  const routes = routesFor(ctx.config);
  const summary = page?.page.summary;
  const body = html`<article class="page page--area">
<p class="breadcrumb"><a href="${routes.targetPath({ kind: 'area-index' })}">${ctx.config.labels.areas}</a></p>
<header class="page-header">
<h1>${area.name}</h1>
${summary ? html`<p class="page-summary">${summary}</p>` : ''}
</header>
${page?.page.location ? renderLocation(page.page.location) : ''}
${page ? pageBody(page) : ''}
<section class="area-pages">
<h2>Pages in ${area.name}</h2>
${summaryList(ctx, view.pages)}
</section>
${page ? pageFooter(ctx, page) : ''}
</article>`;
  return renderLayout(ctx, {
    title: area.name,
    description: summary,
    path: routes.targetPath({ kind: 'area', slug: area.slug }),
    body,
    bodyClass: 'type-area',
  });
}

/** Every group and place type that has places, grouped. Empty ones are left out. */
export function renderPlaceTypeIndex(
  ctx: VocabularyContext,
  pages: readonly PageSummary[],
): string {
  const { vocabulary } = ctx;
  const counts = placeCounts(vocabulary, pages);
  const groups = vocabulary.groups.filter((g) => counts.groups.has(g.slug));
  const body = html`<h1>Places</h1>
${
  groups.length
    ? groups.map(
        (g) => html`<section class="type-group">
<h2>${countedLink(g, counts.groups)}</h2>
<ul class="link-list">${typesWithPlaces(vocabulary, g, counts.types).map((t) => html`<li>${countedLink(t, counts.types)}</li>`)}</ul>
</section>`,
      )
    : html`<p class="empty">No places yet.</p>`
}`;
  return renderLayout(ctx, { title: 'Places', path: '/types', body });
}

/** A group: links to its place types that have places, then every place in the group. */
export function renderGroup(
  ctx: VocabularyContext,
  group: PlaceTypeGroup,
  pages: readonly PageSummary[],
): string {
  const counts = placeCounts(ctx.vocabulary, pages);
  const types = typesWithPlaces(ctx.vocabulary, group, counts.types);
  const body = html`<p class="breadcrumb"><a href="/types">Places</a></p>
<h1>${pluralName(group)}</h1>
${types.length > 1 ? html`<ul class="link-list">${types.map((t) => html`<li>${countedLink(t, counts.types)}</li>`)}</ul>` : ''}
${summaryList(ctx, pages)}`;
  return renderLayout(ctx, { title: pluralName(group), path: `/types/${group.slug}`, body });
}

export function renderPlaceType(
  ctx: VocabularyContext,
  placeType: PlaceType,
  pages: readonly PageSummary[],
): string {
  const group = findGroup(ctx.vocabulary, placeType.group);
  const body = html`<p class="breadcrumb"><a href="/types">Places</a>${group ? html` › <a href="/types/${group.slug}">${pluralName(group)}</a>` : ''}</p>
<h1>${pluralName(placeType)}</h1>
${summaryList(ctx, pages)}`;
  return renderLayout(ctx, {
    title: pluralName(placeType),
    path: `/types/${placeType.slug}`,
    body,
  });
}

export function renderTag(ctx: RenderContext, tag: string, pages: readonly PageSummary[]): string {
  const body = html`<h1>Tagged “${tag}”</h1>${summaryList(ctx, pages)}`;
  return renderLayout(ctx, { title: `Tagged “${tag}”`, path: `/tags/${tag}`, body });
}

/**
 * The 404 page. If a page could live at the path, `createSlug` names it, and the page
 * offers to create it. Red links lead here.
 */
export function renderNotFound(ctx: RenderContext, path: string, createSlug?: string): string {
  const body = html`<h1>Page not found</h1>
<p>There is no page at <code>${path}</code> yet.</p>
${createSlug ? notFoundActions(createSlug) : ''}<p><a href="/">Go to the home page</a></p>`;
  return renderLayout(ctx, { title: 'Page not found', path, body });
}

/** On the 404 page of a free slug: create the page, or search for its words. */
function notFoundActions(slug: string): RawHtml {
  const words = slug.replace(/-/g, ' ');
  return html`<p><a class="button" href="${editPath(slug)}">Create this page</a></p>
<p><a href="/search?q=${encodeURIComponent(words)}">Search for pages about ${words}</a></p>
`;
}

/** The editor of the page with this slug. */
export function editPath(slug: string): string {
  return `/edit/${slug}`;
}

/** The revision history of the page with this slug. */
export function historyPath(slug: string): string {
  return `/edit/${slug}/history`;
}

function renderLocation(location: { lat: number; lng: number }): RawHtml {
  const lat = location.lat.toFixed(5);
  const lng = location.lng.toFixed(5);
  return html`<p class="page-location">
<a href="https://www.openstreetmap.org/?mlat=${lat}&amp;mlon=${lng}#map=18/${lat}/${lng}" rel="noopener">${lat}, ${lng}</a>
</p>`;
}

function pageBody(view: PageView): RawHtml {
  return html`<div class="page-body">
${raw(view.bodyHtml)}
</div>`;
}

/** The tags, backlinks and edit date that every wiki page shows below its body. */
function pageFooter(ctx: RenderContext, view: PageView): RawHtml {
  const { page } = view;
  return html`${page.tags.length ? html`<ul class="tag-list" aria-label="Tags">${page.tags.map((tag) => html`<li><a href="/tags/${tag}">${tag}</a></li>`)}</ul>` : ''}
${view.backlinks.length ? html`<section class="backlinks"><h2>Pages that link here</h2>${linkList(ctx, view.backlinks)}</section>` : ''}
<p class="page-updated">Last edited <time datetime="${page.updatedAt}">${formatDate(page.updatedAt, ctx.config)}</time></p>
<p class="page-actions"><a href="${editPath(page.slug)}">Edit this page</a> <a href="${historyPath(page.slug)}">History</a></p>`;
}

function summaryList(ctx: RenderContext, pages: readonly PageSummary[]): RawHtml {
  if (pages.length === 0) return html`<p class="empty">No pages yet.</p>`;
  const sorted = [...pages].sort((a, b) =>
    a.title.localeCompare(b.title, ctx.config.site.language),
  );
  return html`<ul class="card-list">${sorted.map(
    (p) =>
      html`<li><a href="${routesFor(ctx.config).pagePath(p.slug)}">${p.title}</a>${p.summary ? html`<p>${p.summary}</p>` : ''}</li>`,
  )}</ul>`;
}

function recentList(ctx: RenderContext, recent: readonly RecentChange[]): RawHtml {
  if (recent.length === 0) return html`<p class="empty">No changes yet.</p>`;
  return html`<ol class="recent-list">${recent.map(
    (r) =>
      html`<li><a href="${routesFor(ctx.config).pagePath(r.slug)}">${r.title}</a> <span class="recent-meta">${r.authorName}, <time datetime="${r.createdAt}">${formatDate(r.createdAt, ctx.config)}</time></span>${r.summary ? html`<p>${r.summary}</p>` : ''}</li>`,
  )}</ol>`;
}

function linkList(ctx: RenderContext, links: readonly PageLink[]): RawHtml {
  const routes = routesFor(ctx.config);
  return html`<ul class="link-list">${links.map((l) => html`<li><a href="${routes.pagePath(l.slug)}">${l.title}</a></li>`)}</ul>`;
}

function findEntry<T extends { slug: string }>(
  entries: readonly T[],
  slug: string | undefined,
): T | undefined {
  return slug === undefined ? undefined : entries.find((e) => e.slug === slug);
}

interface PlaceCounts {
  /** Places per group slug, for groups with places. */
  groups: Map<string, number>;
  /** Places per place type slug, for types with places. */
  types: Map<string, number>;
}

function placeCounts(vocabulary: Vocabulary, pages: readonly PageSummary[]): PlaceCounts {
  const types = countBy(pages, (p) => p.placeType);
  const groups = countBy(pages, (p) => findPlaceType(vocabulary, p.placeType)?.group);
  return { groups, types };
}

function typesWithPlaces(
  vocabulary: Vocabulary,
  group: PlaceTypeGroup,
  counts: ReadonlyMap<string, number>,
): PlaceType[] {
  return placeTypesOfGroup(vocabulary, group.slug).filter((t) => counts.has(t.slug));
}

function countedLink(
  entry: { slug: string; name: string; plural?: string },
  counts: ReadonlyMap<string, number>,
): RawHtml {
  return html`<a href="/types/${entry.slug}">${pluralName(entry)}</a> <span class="count">${counts.get(entry.slug) ?? 0}</span>`;
}

function countBy<T>(
  items: readonly T[],
  key: (item: T) => string | undefined,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const k = key(item);
    if (k !== undefined) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}
