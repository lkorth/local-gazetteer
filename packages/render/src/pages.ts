import type {
  Area,
  EventCategory,
  PageLink,
  PageRecord,
  PageSummary,
  PhotoInText,
  PlaceType,
  PlaceTypeGroup,
  RecentChange,
  Tag,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  QUESTIONS_PATH,
  addressLines,
  currentArea,
  currentEventCategories,
  currentPlaceType,
  currentPlaceTypes,
  currentTags,
  descriptionSlug,
  findGroup,
  isOnMap,
  mapKind,
  placeTypesOfGroup,
  pluralName,
  routesFor,
  wordsFromSlug,
} from '@local-gazetteer/core';
import type { RenderContext, VocabularyContext } from './context.js';
import { formatDate, formatTime } from './context.js';
import type { RawHtml } from './html.js';
import { html, raw } from './html.js';
import { icon, placeSymbol } from './icons.js';
import { ADD_PAGE_PATH, ADD_PAGE_TITLE, renderLayout } from './layout.js';
import { externalLink } from './links.js';
import {
  areaIndexWords,
  areaWords,
  entryDescription,
  entryWords,
  eventIndexWords,
  homeDescription,
  placeIndexWords,
  recentWords,
  tagIndexWords,
  tagWords,
} from './listing-descriptions.js';
import { mainPhoto, publicPhoto } from './main-photo.js';
import { basemapAttribute, localityView, mapCredit } from './map-section.js';
import { factLine, formerLabel, kindLabel } from './page-types.js';
import { revisionPath } from './paths.js';
import type { PageQuestions } from './question-section.js';
import { askPath, openQuestions } from './question-section.js';
import type { Crumb } from './structured-data.js';
import { reportLink } from './report-link.js';
import { breadcrumbData, placeData, websiteData } from './structured-data.js';

export interface PageView {
  page: PageRecord;
  /** Sanitized HTML from `renderMarkdown`. */
  bodyHtml: string;
  /** From `renderMarkdown` too: whether the body shows anything. */
  hasText: boolean;
  /** The start of the text as plain words, from `renderMarkdown`. A listing describes itself with it. */
  excerpt?: string;
  /** The main photo as readers see it, from `photoInText`. */
  mainPhoto?: PhotoInText | undefined;
  backlinks: readonly PageLink[];
  /** The newest open questions about the page. Left out without any. */
  questions?: PageQuestions;
}

export function renderPage(ctx: VocabularyContext, pageView: PageView): string {
  const { page } = pageView;
  // Everyone can read the privacy page, also from outside a limit on reading. So it shows nothing
  // that comes from other pages or from readers (decision 0038).
  const view: PageView =
    page.slug === ctx.config.site.privacyPage?.slug
      ? { ...pageView, backlinks: [], questions: { questions: [], total: 0 } }
      : pageView;
  const routes = routesFor(ctx.config);
  const placeType = currentPlaceType(ctx.vocabulary, page.placeType);
  const others = currentPlaceTypes(ctx.vocabulary, page).filter((t) => t !== placeType);
  const events = currentEventCategories(ctx.vocabulary, page.eventCategories);
  const area = currentArea(ctx.vocabulary, page.area);
  const body = html`<article class="page page--${page.type}">
<div class="page-main">
<header class="page-header">
<h1>${page.title}</h1>
<p class="page-meta${placeType ? ' has-symbol' : ''}">
${placeType ? placeSymbol(placeType.symbol) : ''}${placeType ? typeLink(placeType) : ''}${events.length ? html`<span>${events.map((e, i) => html`${i ? ', ' : ''}<a href="/events/${e.slug}">${e.name}</a>`)}</span>` : ''}${page.former ? html` <span class="badge">${formerLabel(page.type)}</span>` : ''}${others.length ? html` <span>${placeType ? 'also ' : ''}${others.map((t, i) => html`${i ? ', ' : ''}${typeLink(t)}`)}</span>` : ''}
${area ? html`<span>in <a href="${routes.targetPath({ kind: 'area', slug: area.slug })}">${area.name}</a></span>` : ''}
</p>
${leadSummary(page.summary, view.hasText)}
</header>
${pageBody(view)}
</div>
${pageSide(ctx, view)}
${editBar(ctx, view)}
</article>`;
  return renderLayout(ctx, {
    title: page.title,
    // Readers see the text, so its start describes a page without a summary. With no words
    // there either, the description of the site stands in.
    description: page.summary || view.excerpt || undefined,
    mainPhoto: publicPhoto(view.mainPhoto),
    path: `/${page.slug}`,
    body,
    bodyClass: `type-${page.type}`,
    ...(ctx.assets.mapScript && hasPlaceMap(ctx, page) ? { scripts: [ctx.assets.mapScript] } : {}),
    // Only for places. Schema.org has no property for a place that has closed, and without one the
    // data would say that it is there.
    ...(page.type === 'place' && !page.former
      ? { structuredData: placeData(ctx, page, placeType, publicPhoto(view.mainPhoto)) }
      : {}),
  });
}

/** The way to a listing, without the listing itself, whose name is the heading. */
function breadcrumb(trail: readonly Crumb[]): RawHtml {
  return html`<p class="breadcrumb">${trail.map((c, i) => html`${i ? ' › ' : ''}<a href="${c.path}">${c.name}</a>`)}</p>`;
}

function typeLink(placeType: PlaceType): RawHtml {
  return html`<a href="/types/${placeType.slug}">${placeType.name}</a>`;
}

export interface HomeView {
  recent: readonly RecentChange[];
  pages: readonly PageSummary[];
}

export function renderHome(ctx: VocabularyContext, view: HomeView): string {
  const { config } = ctx;
  const routes = routesFor(config);
  const counts = placeCounts(ctx.vocabulary, view.pages);
  const groups = ctx.vocabulary.groups.filter((g) => counts.listed.has(g.slug));
  const areas = listedAreas(ctx.vocabulary, view.pages);
  const events = listedEventCategories(ctx.vocabulary, view.pages);
  const body = html`<section class="home-intro">
<h1>${config.site.description ?? config.site.name}</h1>
</section>
<div class="home-top">
<div>
${mapSection(ctx, view.pages, `Browse by place type${areas.length ? ` or ${config.labels.area.toLowerCase()}` : ''}.`)}
</div>
<div class="home-side" data-map-side>
<section>
<h2>Places</h2>
${
  groups.length
    ? html`<ul class="link-list">${groups.map((g) => html`<li class="has-symbol">${placeSymbol(g.symbol)}${countedLink(g, counts.groups)}</li>`)}</ul>`
    : html`<p class="empty">No places yet.</p>`
}
<p><a href="/types">All place types</a></p>
</section>
</div>
</div>
<div class="home-columns">
${
  areas.length
    ? html`<section>
<h2>${config.labels.areas}</h2>
<ul class="link-list">${areas.map((a) => html`<li><a href="${routes.targetPath({ kind: 'area', slug: a.slug })}">${a.name}</a></li>`)}</ul>
</section>`
    : ''
}
${
  events.length
    ? html`<section>
<h2>Events</h2>
<ul class="link-list">${events.map((e) => html`<li><a href="/events/${e.slug}">${pluralName(e)}</a></li>`)}</ul>
<p><a href="/events">All event categories</a></p>
</section>`
    : ''
}
<section class="home-recent">
<h2>Recently edited</h2>
${recentList(ctx, view.recent)}
<p><a href="/recent">All recent changes</a></p>
</section>
<section>
<h2>Open questions</h2>
<p>See what people are asking. Maybe you know the answer.</p>
<p><a href="${QUESTIONS_PATH}">All open questions</a></p>
</section>
</div>`;
  return renderLayout(ctx, {
    description: homeDescription(ctx),
    path: '/',
    structuredData: websiteData(ctx),
    body,
    bodyClass: 'home',
    ...(ctx.assets.mapScript ? { scripts: [ctx.assets.mapScript] } : {}),
  });
}

/**
 * The map of the locality. The map script reads the data attributes and draws the map over
 * the text, which stays for readers without the script (decision 0013).
 */
function mapSection(ctx: RenderContext, pages: readonly PageSummary[], fallback: string): RawHtml {
  const places = routesFor(ctx.config).targetPath({ kind: 'map-places' });
  return html`<section class="map" aria-label="Map" data-map data-places="${places}"${localityView(ctx)}${basemapAttribute(ctx)}>
<p class="map-fallback">Every place on the map is also in the lists. ${fallback}</p>
</section>${mapCredit(ctx)}${mapLayers(pages)}`;
}

/**
 * Holds the place for the checkbox that shows the history, which the map leaves out at first, with
 * the number of pages. The map script fills it, because the map needs the script anyway.
 */
function mapLayers(pages: readonly PageSummary[]): RawHtml | '' {
  const count = pages.filter((page) => isOnMap(page) && mapKind(page)).length;
  return count
    ? html`\n<div class="map-layers" data-map-layers data-map-optional data-history="${count}"></div>`
    : '';
}

export function renderRecent(ctx: RenderContext, recent: readonly RecentChange[]): string {
  const body = html`<h1>Recent changes</h1>${recentByDay(ctx, recent)}`;
  const description = recent.length ? recentWords(ctx) : null;
  return renderLayout(ctx, { title: 'Recent changes', description, path: '/recent', body });
}

/**
 * What the browser shows without a connection, for a page that it did not keep (decision
 * 0014). It appears at the address of that page, so the empty link tries the same page again.
 * The reader script fills the list of the pages that the browser did keep.
 */
export function renderOffline(ctx: RenderContext): string {
  const body = html`<h1>No connection</h1>
<p>This page isn’t saved on your device, so it needs an internet connection.</p>
<p><a class="button" href="">Try again</a></p>
<section data-saved-pages hidden>
<h2>Pages on your device</h2>
<p>You opened these pages before, so you can read them now.</p>
</section>`;
  return renderLayout(ctx, { title: 'No connection', path: '/offline', body, noindex: true });
}

/**
 * Every area that has pages or a description page, with its summary. Rendered even with no
 * areas, so the navigation never leads to a missing page.
 */
export function renderAreaIndex(ctx: VocabularyContext, pages: readonly PageSummary[]): string {
  const { labels } = ctx.config;
  const routes = routesFor(ctx.config);
  const counts = countBy(pages, (p) => [currentArea(ctx.vocabulary, p.area)?.slug]);
  const summaries = descriptionSummaries(pages);
  const areas = listedAreas(ctx.vocabulary, pages);
  const body = html`<h1>${labels.areas}</h1>
${
  areas.length
    ? html`<ul class="card-list">${areas.map((a) => {
        const description = summaries.get(descriptionSlug('areas', a.slug));
        return html`<li><a href="${routes.targetPath({ kind: 'area', slug: a.slug })}">${a.name}</a> <span class="count">${counts.get(a.slug) ?? 0} pages</span>${description ? html`<p>${description}</p>` : ''}</li>`;
      })}</ul>`
    : html`<p class="empty">No ${labels.areas.toLowerCase()} yet.</p>`
}
${addPageLine(MISSING)}`;
  return renderLayout(ctx, {
    title: labels.areas,
    description: areas.length ? areaIndexWords(ctx) : null,
    path: routes.targetPath({ kind: 'area-index' }),
    body,
  });
}

export interface AreaView {
  area: Area;
  /** The pages in the area. */
  pages: readonly PageSummary[];
  /** The area's description page, if someone wrote one. */
  page?: PageView;
}

/** An area: the text of its description page, followed by the pages in the area. */
export function renderArea(ctx: VocabularyContext, view: AreaView): string {
  const { area, page } = view;
  const routes = routesFor(ctx.config);
  const path = routes.targetPath({ kind: 'area', slug: area.slug });
  const trail = [
    { name: ctx.config.labels.areas, path: routes.targetPath({ kind: 'area-index' }) },
  ];
  const body = html`<article class="page page--area">
${breadcrumb(trail)}
<div class="page-main">
<header class="page-header">
<h1>${area.name}</h1>
${page ? leadSummary(page.page.summary, page.hasText) : ''}
</header>
${page ? pageBody(page) : ''}
<section class="area-pages">
<h2>Pages in ${area.name}</h2>
${summaryList(ctx, view.pages, { kind: true })}
${addPageLine(MISSING)}
</section>
</div>
${
  page
    ? html`${pageSide(ctx, page)}
${editBar(ctx, page)}`
    : describeAction(descriptionSlug('areas', area.slug))
}
</article>`;
  return renderLayout(ctx, {
    title: area.name,
    description: entryDescription(page, areaWords(ctx, area.name), view.pages),
    mainPhoto: publicPhoto(page?.mainPhoto),
    path,
    body,
    structuredData: breadcrumbData(ctx, [...trail, { name: area.name, path }]),
    bodyClass: 'type-area',
  });
}

/**
 * Every group and place type that has places or a description page, grouped, with the
 * summaries of their description pages. Others are left out.
 */
export function renderPlaceTypeIndex(
  ctx: VocabularyContext,
  pages: readonly PageSummary[],
): string {
  const { vocabulary } = ctx;
  const counts = placeCounts(vocabulary, pages);
  const summaries = descriptionSummaries(pages);
  const summary = (slug: string) => {
    const text = summaries.get(descriptionSlug('types', slug));
    return text ? html`<p>${text}</p>` : '';
  };
  const groups = vocabulary.groups.filter((g) => counts.listed.has(g.slug));
  const body = html`<h1>Places</h1>
${
  groups.length
    ? groups.map((g) => {
        const types = typesWithPlaces(vocabulary, g, counts);
        return html`<section class="type-group">
<h2>${countedLink(g, counts.groups)}</h2>
${summary(g.slug)}${types.length ? html`<ul class="link-list">${types.map((t) => html`<li class="has-symbol">${placeSymbol(t.symbol)}${countedLink(t, counts.types)}${summary(t.slug)}</li>`)}</ul>` : ''}
</section>`;
      })
    : html`<p class="empty">No places yet.</p>`
}
${addPageLine(MISSING)}`;
  const description = groups.length ? placeIndexWords(ctx) : null;
  return renderLayout(ctx, { title: 'Places', description, path: '/types', body });
}

export interface GroupView {
  group: PlaceTypeGroup;
  /** The places of every type in the group. */
  pages: readonly PageSummary[];
  /**
   * The description pages of the group's place types. A place type with one is linked from
   * the group, even with no places.
   */
  descriptions?: readonly PageSummary[];
  /** The group's description page, if someone wrote one. */
  page?: PageView;
}

/**
 * A group: its description, links to its listed place types, then every place in the group.
 * With one listed type and places, the places say enough, so the links are left out.
 */
export function renderGroup(ctx: VocabularyContext, view: GroupView): string {
  const { group, pages, page } = view;
  const counts = placeCounts(ctx.vocabulary, [...pages, ...(view.descriptions ?? [])]);
  const types = typesWithPlaces(ctx.vocabulary, group, counts);
  const name = pluralName(group);
  const path = `/types/${group.slug}`;
  const trail = [{ name: 'Places', path: '/types' }];
  const body = html`<article class="page page--entry">
${breadcrumb(trail)}
<div class="page-main">
${entryHeader(name, page)}
${types.length > 1 || (types.length && !pages.length) ? html`<ul class="link-list">${types.map((t) => html`<li class="has-symbol">${placeSymbol(t.symbol)}${countedLink(t, counts.types)}</li>`)}</ul>` : ''}
<section class="entry-pages">
<h2>Places</h2>
${summaryList(ctx, pages, { kind: true, area: true })}
${addPageLine(MISSING)}
</section>
</div>
${
  page
    ? html`${pageSide(ctx, page)}
${editBar(ctx, page)}`
    : describeAction(descriptionSlug('types', group.slug))
}
</article>`;
  return renderLayout(ctx, {
    title: name,
    description: entryDescription(page, entryWords(ctx, name), pages),
    mainPhoto: publicPhoto(page?.mainPhoto),
    path,
    body,
    structuredData: breadcrumbData(ctx, [...trail, { name, path }]),
  });
}

export interface PlaceTypeView {
  placeType: PlaceType;
  pages: readonly PageSummary[];
  /** The place type's description page, if someone wrote one. */
  page?: PageView;
}

export function renderPlaceType(ctx: VocabularyContext, view: PlaceTypeView): string {
  const { placeType, pages, page } = view;
  const group = findGroup(ctx.vocabulary, placeType.group);
  const name = pluralName(placeType);
  const path = `/types/${placeType.slug}`;
  const trail = [
    { name: 'Places', path: '/types' },
    ...(group ? [{ name: pluralName(group), path: `/types/${group.slug}` }] : []),
  ];
  const body = html`<article class="page page--entry">
${breadcrumb(trail)}
<div class="page-main">
${entryHeader(name, page)}
<section class="entry-pages">
<h2>Places</h2>
${summaryList(ctx, pages, { area: true })}
${addPageLine(MISSING)}
</section>
</div>
${
  page
    ? html`${pageSide(ctx, page)}
${editBar(ctx, page)}`
    : describeAction(descriptionSlug('types', placeType.slug))
}
</article>`;
  return renderLayout(ctx, {
    title: name,
    description: entryDescription(page, entryWords(ctx, name), pages),
    mainPhoto: publicPhoto(page?.mainPhoto),
    path,
    body,
    structuredData: breadcrumbData(ctx, [...trail, { name, path }]),
  });
}

/** The heading of an entry's listing, with the text of its description page, or else its summary. */
function entryHeader(name: string, page: PageView | undefined): RawHtml {
  return html`<header class="page-header">
<h1>${name}</h1>
${page ? leadSummary(page.page.summary, page.hasText) : ''}
</header>
${page ? pageBody(page) : ''}`;
}

/** On a listing with no description page yet: the link that starts one. */
function describeAction(storageSlug: string): RawHtml {
  return html`<div class="page-edit">
<p class="page-actions"><a class="button button-secondary" href="${editPath(storageSlug)}">${icon('edit')}Write a description</a></p>
</div>`;
}

export interface EventCategoryView {
  category: EventCategory;
  /** The events and event series in the category. */
  pages: readonly PageSummary[];
  /** The category's description page, if someone wrote one. */
  page?: PageView;
}

export function renderEventCategory(ctx: VocabularyContext, view: EventCategoryView): string {
  const { category, pages, page } = view;
  const name = pluralName(category);
  const path = `/events/${category.slug}`;
  const trail = [{ name: 'Events', path: '/events' }];
  const body = html`<article class="page page--entry">
${breadcrumb(trail)}
<div class="page-main">
${entryHeader(name, page)}
<section class="entry-pages">
<h2>Events</h2>
${summaryList(ctx, pages)}
</section>
</div>
${
  page
    ? html`${pageSide(ctx, page)}
${editBar(ctx, page)}`
    : describeAction(descriptionSlug('events', category.slug))
}
</article>`;
  return renderLayout(ctx, {
    title: name,
    description: entryDescription(page, entryWords(ctx, name), pages),
    mainPhoto: publicPhoto(page?.mainPhoto),
    path,
    body,
    structuredData: breadcrumbData(ctx, [...trail, { name, path }]),
  });
}

/** Every event category that has events or a description page, in order, with its summary. */
export function renderEventCategoryIndex(
  ctx: VocabularyContext,
  pages: readonly PageSummary[],
): string {
  const { vocabulary } = ctx;
  const counts = countBy(pages, (p) =>
    currentEventCategories(vocabulary, p.eventCategories).map((e) => e.slug),
  );
  const summaries = descriptionSummaries(pages);
  const categories = listedEventCategories(vocabulary, pages);
  const body = html`<h1>Events</h1>
${
  categories.length
    ? html`<ul class="link-list">${categories.map((e) => {
        const summary = summaries.get(descriptionSlug('events', e.slug));
        return html`<li><a href="/events/${e.slug}">${pluralName(e)}</a> <span class="count">${counts.get(e.slug) ?? 0}</span>${summary ? html`<p>${summary}</p>` : ''}</li>`;
      })}</ul>`
    : html`<p class="empty">No event categories yet.</p>`
}`;
  const description = categories.length ? eventIndexWords(ctx) : null;
  return renderLayout(ctx, { title: 'Events', description, path: '/events', body });
}

export interface TagView {
  tag: Tag;
  /** The pages with the tag, or with an alias of it. */
  pages: readonly PageSummary[];
  /** The tag's description page, if someone wrote one. */
  page?: PageView;
}

export function renderTag(ctx: VocabularyContext, view: TagView): string {
  const { tag, pages, page } = view;
  const title = `Tagged “${tag.name}”`;
  const path = `/tags/${tag.slug}`;
  const trail = [{ name: 'Tags', path: '/tags' }];
  const body = html`<article class="page page--entry">
${breadcrumb(trail)}
<div class="page-main">
${entryHeader(title, page)}
<section class="entry-pages">
<h2>Pages</h2>
${summaryList(ctx, pages, { kind: true })}
</section>
</div>
${
  page
    ? html`${pageSide(ctx, page)}
${editBar(ctx, page)}`
    : describeAction(descriptionSlug('tags', tag.slug))
}
</article>`;
  return renderLayout(ctx, {
    title,
    description: entryDescription(page, tagWords(ctx, tag.name), pages),
    mainPhoto: publicPhoto(page?.mainPhoto),
    path,
    body,
    structuredData: breadcrumbData(ctx, [...trail, { name: tag.name, path }]),
  });
}

/** Every approved tag that has pages or a description page, by name, with its summary. */
export function renderTagIndex(ctx: VocabularyContext, pages: readonly PageSummary[]): string {
  const { vocabulary } = ctx;
  const counts = countBy(pages, (p) => currentTags(vocabulary, p.tags).map((t) => t.slug));
  const described = descriptionSummaries(pages, { all: true });
  const tags = vocabulary.tags.filter(
    (t) => counts.has(t.slug) || described.has(descriptionSlug('tags', t.slug)),
  );
  const body = html`<h1>Tags</h1>
${
  tags.length
    ? html`<ul class="link-list">${tags.map((t) => {
        const summary = described.get(descriptionSlug('tags', t.slug));
        return html`<li><a href="/tags/${t.slug}">${t.name}</a> <span class="count">${counts.get(t.slug) ?? 0}</span>${summary ? html`<p>${summary}</p>` : ''}</li>`;
      })}</ul>`
    : html`<p class="empty">No tags yet.</p>`
}`;
  const description = tags.length ? tagIndexWords(ctx) : null;
  return renderLayout(ctx, { title: 'Tags', description, path: '/tags', body });
}

/**
 * The 404 page. If a page could live at the path, `createSlug` names it, and the page
 * offers to create it. Red links lead here.
 */
export function renderNotFound(ctx: RenderContext, path: string, createSlug?: string): string {
  const body = html`<h1>Page not found</h1>
<p>There is no page at <code>${path}</code> yet.</p>
${createSlug ? notFoundActions(createSlug) : ''}<p><a href="/">Go to the home page</a></p>`;
  return renderLayout(ctx, { title: 'Page not found', path, body, notFound: true });
}

/**
 * The 404 page of a vocabulary entry that no page names yet. Wiki links can lead here, so it offers to write the first description.
 */
export function renderEmptyListing(
  ctx: VocabularyContext,
  path: string,
  entry: { name: string; storageSlug: string },
): string {
  const body = html`<h1>${entry.name}</h1>
<p class="empty">No pages are listed here yet.</p>
<p><a class="button" href="${editPath(entry.storageSlug)}">Write a description</a></p>
<p><a href="/">Go to the home page</a></p>`;
  return renderLayout(ctx, { title: entry.name, path, body, notFound: true });
}

/** On the 404 page of a free slug: create the page, or search for its words. */
function notFoundActions(slug: string): RawHtml {
  const words = wordsFromSlug(slug);
  return html`<p><a class="button" href="${addPagePath(words)}">Create this page</a></p>
<p><a href="/search?q=${encodeURIComponent(words)}">Search for pages about ${words}</a></p>
`;
}

/** The editor of the page with this slug. For a new page, the form can start with a title. */
export function editPath(slug: string, title = ''): string {
  return `/edit/${slug}${title ? `?title=${encodeURIComponent(title)}` : ''}`;
}

/**
 * Where a new page starts, with this title if there is one. The server looks for a page like it
 * first, then opens the editor.
 */
export function addPagePath(title = ''): string {
  return `${ADD_PAGE_PATH}${title ? `?title=${encodeURIComponent(title)}` : ''}`;
}

/** What the lists of places and areas ask at their end. */
const MISSING = 'Something missing?';

/** One quiet line below a list, for a reader who misses something in it. */
export function addPageLine(question: string, title?: string): RawHtml {
  return html`<p class="hint">${question} <a href="${addPagePath(title)}">${ADD_PAGE_TITLE}</a></p>`;
}

/** The revision history of the page with this slug. */
export function historyPath(slug: string): string {
  return `/edit/${slug}/history`;
}

/** Near enough to show the streets around a place by name. */
const PLACE_MAP_ZOOM = 15;

/** True if the page shows a small map. Without a basemap it would be a marker on an empty sheet. */
function hasPlaceMap(ctx: RenderContext, page: PageRecord): boolean {
  return isOnMap(page) && ctx.config.map.basemap !== undefined;
}

/** Where a page is: its address, a small map and a link to a map app, as far as it has them. */
function renderWhere(ctx: VocabularyContext, page: PageRecord): RawHtml | '' {
  const { address, location } = page;
  if (!address && !location) return '';
  return html`<section class="page-location">
<h2>Where it is</h2>
${address ? html`<p class="page-address">${addressLines(address, ctx.config).map((line, i) => html`${i ? raw('<br>') : ''}${line}`)}</p>\n` : ''}${location ? renderPoint(ctx, page, location) : ''}
</section>`;
}

/**
 * A small map, and a link that opens the point in a map app. The link leads to a map on the web,
 * and the reader script changes it to the app of the device.
 */
function renderPoint(
  ctx: VocabularyContext,
  page: PageRecord,
  location: { lat: number; lng: number },
): RawHtml {
  const lat = location.lat.toFixed(5);
  const lng = location.lng.toFixed(5);
  const symbol = currentPlaceType(ctx.vocabulary, page.placeType)?.symbol ?? 'dot';
  const map = hasPlaceMap(ctx, page)
    ? html`<div class="place-map" data-map-optional>
<div class="map" role="img" aria-label="Map of the streets around ${page.title}" data-map data-center="${lng},${lat}" data-zoom="${PLACE_MAP_ZOOM}" data-symbol="${symbol}"${basemapAttribute(ctx)}></div>${mapCredit(ctx)}
</div>
`
    : '';
  const link = externalLink(
    ctx,
    `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=18/${lat}/${lng}`,
    `Open ${lat}, ${lng} in maps`,
    {
      attributes: html` data-maps-link data-lat="${lat}" data-lng="${lng}" data-title="${page.title}"`,
    },
  );
  return html`${map}<p>${link}</p>`;
}

/**
 * The summary at the top of a page without a text, which would be blank otherwise. A text says the
 * same in its first lines, so a page with one goes straight to it. The preview has the same rule.
 */
export function leadSummary(summary: string | undefined, hasText: boolean): RawHtml | '' {
  return summary && !hasText ? html`<p class="page-summary">${summary}</p>` : '';
}

function pageBody(view: PageView): RawHtml {
  return html`${mainPhoto(view.mainPhoto)}<div class="page-body">
${raw(view.bodyHtml)}
</div>`;
}

/**
 * The address, location, tags and backlinks of a wiki page. They sit beside the text on a wide screen
 * and below it on a narrow one. Left out if the page has none of them.
 */
function pageSide(ctx: VocabularyContext, view: PageView): RawHtml | '' {
  const { page, backlinks } = view;
  const tags = currentTags(ctx.vocabulary, page.tags);
  const where = renderWhere(ctx, page);
  if (!where && !tags.length && !backlinks.length) return '';
  return html`<aside class="page-side" aria-label="About this page">
${where}
${tags.length ? html`<section><h2>Tags</h2><ul class="tag-list" aria-label="Tags">${tags.map((t) => html`<li><a href="/tags/${t.slug}">${t.name}</a></li>`)}</ul></section>` : ''}
${backlinks.length ? html`<section class="backlinks"><h2>Pages that link here</h2>${linkList(ctx, backlinks)}</section>` : ''}
</aside>`;
}

/** The open questions, the buttons to edit and see the history, and the edit date, that every wiki page ends with. */
function editBar(ctx: RenderContext, { page, questions }: PageView): RawHtml {
  const open = questions ? openQuestions(page, questions) : '';
  // The section has the link too, so it is here only without one.
  const ask = open ? '' : html` <a href="${askPath(page.slug)}">Ask a question about this page</a>`;
  const report = reportLink(ctx, { kind: 'page', target: page.slug }, 'page');
  return html`${open}<div class="page-edit">
<p class="page-actions"><a class="button button-primary" href="${editPath(page.slug)}">${icon('edit')}Edit this page</a> <a class="button button-secondary" href="${historyPath(page.slug)}">${icon('history')}History</a>${ask}</p>
<p class="page-updated">Last edited <time datetime="${page.updatedAt}" data-relative>${formatDate(page.updatedAt, ctx.config)}</time>${report && html`<span class="page-report"> · ${report}</span>`}</p>
</div>`;
}

/**
 * What each row of a list says about its page, besides the street of its address. A list leaves
 * out what its heading already says.
 */
interface RowFacts {
  /** The place type, or the kind of page if it has none. */
  kind?: boolean;
  area?: boolean;
}

/**
 * Rows of pages, each with the symbol of its place type. A list with no places has none. Places
 * that have closed or are gone come last, and then event series that have ended, each under a
 * heading of their own. Without `facts`, a row has no line of them.
 */
function summaryList(
  ctx: VocabularyContext,
  pages: readonly PageSummary[],
  facts?: RowFacts,
): RawHtml {
  if (pages.length === 0) return html`<p class="empty">No pages yet.</p>`;
  const sorted = [...pages].sort((a, b) =>
    a.title.localeCompare(b.title, ctx.config.site.language),
  );
  const typeOf = (p: PageSummary) => currentPlaceType(ctx.vocabulary, p.placeType);
  const row = sorted.some(typeOf)
    ? (p: PageSummary) => html`<li class="has-symbol">${placeSymbol(typeOf(p)?.symbol)}`
    : () => html`<li>`;
  const factsOf = (p: PageSummary) => {
    const line =
      facts &&
      factLine([
        facts.kind && (typeOf(p)?.name ?? kindLabel(ctx.config, p)),
        facts.area && currentArea(ctx.vocabulary, p.area)?.name,
        p.address?.street,
      ]);
    return line ? html`<p class="result-meta">${line}</p>` : '';
  };
  const list = (rows: readonly PageSummary[]) =>
    html`<ul class="card-list">${rows.map(
      (p) =>
        html`${row(p)}<a href="${routesFor(ctx.config).pagePath(p.slug)}">${p.title}</a>${factsOf(p)}${p.summary ? html`<p>${p.summary}</p>` : ''}</li>`,
    )}</ul>`;
  const former = sorted.filter((p) => p.former);
  const isEvent = (p: PageSummary) => p.type === 'event-series';
  const parts: [heading: string, rows: PageSummary[]][] = [
    ['', sorted.filter((p) => !p.former)],
    ['No longer here', former.filter((p) => !isEvent(p))],
    ['No longer taking place', former.filter(isEvent)],
  ];
  return html`${parts
    .filter(([, rows]) => rows.length)
    .map(
      ([heading, rows], i) =>
        html`${i ? '\n' : ''}${heading ? html`<h3>${heading}</h3>\n` : ''}${list(rows)}`,
    )}`;
}

/** The short list on the home page. */
function recentList(ctx: RenderContext, recent: readonly RecentChange[]): RawHtml {
  if (recent.length === 0) return noChanges();
  return html`<ol class="recent-list">${recent.map(
    (r) => html`<li>${changeFacts(ctx, r, formatDate(r.createdAt, ctx.config, 'short'))}</li>`,
  )}</ol>`;
}

/**
 * The list of `/recent`: a heading for each day in the locality's time zone, and a link to each
 * edit. The page is stored, so no day is called "Today".
 */
function recentByDay(ctx: RenderContext, recent: readonly RecentChange[]): RawHtml {
  if (recent.length === 0) return noChanges();
  const days = new Map<string, RecentChange[]>();
  for (const change of recent) {
    const day = formatDate(change.createdAt, ctx.config);
    const changes = days.get(day);
    if (changes) changes.push(change);
    else days.set(day, [change]);
  }
  return html`${[...days].map(
    ([day, changes]) =>
      html`<h2>${day}</h2>
<ol class="recent-list">${changes.map(
        (r) =>
          html`<li>${changeFacts(ctx, r, formatTime(r.createdAt, ctx.config))}
<a class="change-link" href="${revisionPath(r.slug, r.revisionId)}">See what changed<span class="visually-hidden"> on ${r.title}</span></a></li>`,
      )}</ol>`,
  )}`;
}

const noChanges = (): RawHtml => html`<p class="empty">No changes yet.</p>`;

/** The page, the summary, the author and the time of one change. */
function changeFacts(ctx: RenderContext, r: RecentChange, time: string): RawHtml {
  return html`<a href="${routesFor(ctx.config).pagePath(r.slug)}">${r.title}</a>${r.summary ? html`<p>${r.summary}</p>` : ''} <span class="recent-meta">${r.authorName}</span> <time class="recent-meta" datetime="${r.createdAt}" data-relative>${time}</time>`;
}

function linkList(ctx: RenderContext, links: readonly PageLink[]): RawHtml {
  const routes = routesFor(ctx.config);
  return html`<ul class="link-list">${links.map((l) => html`<li><a href="${routes.pagePath(l.slug)}">${l.title}</a></li>`)}</ul>`;
}

interface PlaceCounts {
  /** Places per group slug, for groups with places. */
  groups: Map<string, number>;
  /** Places per place type slug, for types with places. */
  types: Map<string, number>;
  /**
   * Groups and place types that get a page and a place in the index: they have places or a
   * description page. A group with a listed place type is listed too.
   */
  listed: Set<string>;
}

function placeCounts(vocabulary: Vocabulary, pages: readonly PageSummary[]): PlaceCounts {
  const types = countBy(pages, (p) => currentPlaceTypes(vocabulary, p).map((t) => t.slug));
  const groups = countBy(pages, (p) => currentPlaceTypes(vocabulary, p).map((t) => t.group));
  const described = new Set(
    [...descriptionSummaries(pages, { all: true }).keys()]
      .filter((slug) => slug.startsWith('types/'))
      .map((slug) => slug.slice('types/'.length)),
  );
  const listed = new Set([...types.keys(), ...groups.keys(), ...described]);
  for (const type of vocabulary.placeTypes) if (listed.has(type.slug)) listed.add(type.group);
  return { groups, types, listed };
}

/** The places in each group, by slug, as `/types` counts them. */
export function placesPerGroup(
  vocabulary: Vocabulary,
  pages: readonly PageSummary[],
): ReadonlyMap<string, number> {
  return placeCounts(vocabulary, pages).groups;
}

function typesWithPlaces(
  vocabulary: Vocabulary,
  group: PlaceTypeGroup,
  counts: PlaceCounts,
): PlaceType[] {
  return placeTypesOfGroup(vocabulary, group.slug).filter((t) => counts.listed.has(t.slug));
}

/** The areas that get a page and a place in the index: they have pages or a description. */
function listedAreas(vocabulary: Vocabulary, pages: readonly PageSummary[]): Area[] {
  const used = new Set(pages.map((p) => currentArea(vocabulary, p.area)?.slug));
  const described = descriptionSummaries(pages, { all: true });
  return vocabulary.areas.filter(
    (a) => used.has(a.slug) || described.has(descriptionSlug('areas', a.slug)),
  );
}

/** The event categories with events or a description page. */
function listedEventCategories(
  vocabulary: Vocabulary,
  pages: readonly PageSummary[],
): EventCategory[] {
  const used = new Set(
    pages.flatMap((p) => currentEventCategories(vocabulary, p.eventCategories).map((e) => e.slug)),
  );
  const described = descriptionSummaries(pages, { all: true });
  return vocabulary.eventCategories.filter(
    (e) => used.has(e.slug) || described.has(descriptionSlug('events', e.slug)),
  );
}

/**
 * Description pages by storage slug, with their summaries. Without `all`, only the pages
 * that have a summary.
 */
function descriptionSummaries(
  pages: readonly PageSummary[],
  options: { all?: boolean } = {},
): Map<string, string> {
  return new Map(
    pages
      .filter((p) => p.type === 'description' && (options.all || p.summary))
      .map((p) => [p.slug, p.summary ?? '']),
  );
}

function countedLink(
  entry: { slug: string; name: string; plural?: string },
  counts: ReadonlyMap<string, number>,
): RawHtml {
  return html`<a href="/types/${entry.slug}">${pluralName(entry)}</a> <span class="count">${counts.get(entry.slug) ?? 0}</span>`;
}

/** How many items have each key. An item counts once for a key that it has twice. */
function countBy<T>(
  items: readonly T[],
  keys: (item: T) => readonly (string | undefined)[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const key of new Set(keys(item)))
      if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}
