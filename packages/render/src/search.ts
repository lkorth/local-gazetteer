import type {
  GazetteerConfig,
  SearchFilter,
  SearchResult,
  SnippetPart,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  currentArea,
  photoFilePath,
  routesFor,
  slugify,
  splitSnippet,
} from '@local-gazetteer/core';
import { PAGE_TYPE_LABELS, factLine, formerLabel, kindLabel } from './page-types.js';
import type { RenderContext } from './context.js';
import type { RawHtml } from './html.js';
import { html, raw } from './html.js';
import { renderLayout } from './layout.js';
import { addPageLine, addPagePath } from './pages.js';
import { thumbnail } from './photo-pages.js';

export interface SearchView {
  /** The normalized query. Empty when the visitor has not searched yet. */
  query: string;
  filter: SearchFilter;
  results: readonly SearchResult[];
  /** True if more pages match than the results show. */
  more: boolean;
  /**
   * For the area filter, and for the area of each result. Null if the server refused the
   * search, because the visitor searches too often.
   */
  vocabulary: Vocabulary | null;
}

/**
 * The search page. The server renders it for each query, with no script, so it works like a
 * reading page. Search engines are asked to skip it.
 */
export function renderSearch(ctx: RenderContext, view: SearchView): string {
  const { config } = ctx;
  const { query, filter } = view;
  const areas = view.vocabulary?.areas ?? [];
  // A description page is what a reader finds under the name of an area or a type, so it is no kind
  // to choose.
  const kinds = Object.entries(PAGE_TYPE_LABELS).filter(([value]) => value !== 'description');
  const body = html`<h1>Search</h1>
<form class="search-form" role="search" aria-label="Search pages" action="/search" method="get">
<div class="field">
<label for="search-q">Words to find</label>
<input id="search-q" type="search" name="q" maxlength="200" value="${query}" data-suggest>
</div>
<details class="search-filters"${filter.type || filter.area ? raw(' open') : ''}>
<summary>Filters</summary>
<div class="field--pair">
<div class="field">
<label for="search-type">Kind of page</label>
<select id="search-type" name="type"><option value="">Any kind</option>${kinds.map(([value, label]) => option(value, label, filter.type))}</select>
</div>
${
  areas.length
    ? html`<div class="field">
<label for="search-area">${config.labels.area}</label>
<select id="search-area" name="area"><option value="">Any</option>${areas.map((a) => option(a.slug, a.name, filter.area))}</select>
</div>
`
    : ''
}</div>
</details>
${!areas.length && filter.area ? html`<input type="hidden" name="area" value="${filter.area}">\n` : ''}<div class="form-actions"><button class="button-primary" type="submit">Search</button></div>
</form>
${!view.vocabulary ? html`<p class="empty">Too many searches came from your network in the last minute. Wait a minute, then press Search again.</p>` : query ? results(ctx, view, view.vocabulary) : html`<p class="hint">Search finds words in the title, summary, address, tags, categories and text of every page.</p>`}`;
  return renderLayout(ctx, {
    title: query ? `Search: ${query}` : 'Search',
    path: '/search',
    body,
    noindex: true,
    ...(view.vocabulary ? { showAreas: areas.length > 0 } : {}),
  });
}

function results(ctx: RenderContext, view: SearchView, vocabulary: Vocabulary): RawHtml {
  const routes = routesFor(ctx.config);
  // The words start the title of a new page, if a page can have that title.
  const title = routes.isValidPageSlug(slugify(view.query)) ? view.query : '';
  // The form looks for similar pages on the whole site, so it finds one that a filter hides here.
  const addLine = addPageLine('Can’t find it?', title);
  if (view.results.length === 0) {
    // With a filter, a page with this name can exist, so a button would promise too much.
    const filtered = view.filter.type !== undefined || view.filter.area !== undefined;
    return html`<p class="empty">No pages match <q>${view.query}</q>.</p>
${filtered ? addLine : title ? html`<p><a class="button" href="${addPagePath(title)}">Create a page called ${view.query}</a></p>` : ''}`;
  }
  const count = view.results.length;
  return html`<p>${view.more ? `Top ${count} matches` : count === 1 ? 'One page matches' : `${count} pages match`}:</p>
${resultList(ctx, view.results, vocabulary)}
${view.more ? html`<p class="hint">Add words to narrow the search.</p>\n` : ''}${addLine}`;
}

/**
 * What a found page is, in one line: its kind, whether it belongs to the past (`formerLabel`), and
 * the name of its area. For example "Place · Former · Old Town".
 */
export function resultKind(
  config: GazetteerConfig,
  page: SearchResult['page'],
  area: string | undefined,
): string {
  return factLine([kindLabel(config, page), page.former && formerLabel(page.type), area]);
}

/** Pages that a search found, each with its kind and with the words around the match. */
export function resultList(
  ctx: RenderContext,
  results: readonly SearchResult[],
  vocabulary: Vocabulary,
): RawHtml {
  const routes = routesFor(ctx.config);
  return html`<ol class="search-results">${results.map(({ page, snippet, address, photo }) => {
    const area = currentArea(vocabulary, page.area)?.name;
    const parts = splitSnippet(snippet);
    const excerpt = parts.some((p) => p.marked)
      ? html`<p>${markedText(parts)}</p>`
      : page.summary
        ? html`<p>${page.summary}</p>`
        : '';
    // It says why the page is here, because the text may not name the street.
    const place = address ? html`<p>${markedText(splitSnippet(address))}</p>` : '';
    const words = html`<a href="${routes.pagePath(page.slug)}">${page.title}</a> <span class="result-meta">${resultKind(ctx.config, page, area)}</span>${place}${excerpt}`;
    return photo
      ? html`<li class="has-photo"><div>${words}</div>${thumbnail(photo, photoFilePath)}</li>`
      : html`<li>${words}</li>`;
  })}</ol>`;
}

function markedText(parts: readonly SnippetPart[]): (RawHtml | string)[] {
  return parts.map((p) => (p.marked ? html`<mark>${p.text}</mark>` : p.text));
}

function option(value: string, label: string, selected: string | undefined): RawHtml {
  return value === selected
    ? html`<option value="${value}" selected>${label}</option>`
    : html`<option value="${value}">${label}</option>`;
}
