import type { BrokenLink, LinkProblem } from '@local-gazetteer/core';
import type { AppContext } from './app-layout.js';
import { appLayout, csrfField, errorList, tieProblems } from './app-layout.js';
import { formatDate } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { externalLink } from './links.js';
import { BROKEN_LINKS_PATH, BROKEN_LINKS_TITLE } from './moderation-menu.js';
import { editPath } from './pages.js';

/** Letters of an address in the name of a button, because screen readers read all of it. */
const ADDRESS_IN_BUTTON = 100;

const PROBLEMS: Record<LinkProblem, string> = {
  'not-found': 'The site says that this page doesn’t exist.',
  'no-host': 'There’s no site with this name anymore.',
};

export interface BrokenLinksView {
  links: readonly BrokenLink[];
  /** True if there are more than the ones in `links`. */
  hasMore: boolean;
  errors?: readonly string[];
}

/** The list of links to other sites that no longer work (decision 0034). */
export function renderBrokenLinks(ctx: AppContext, view: BrokenLinksView): string {
  const { links, hasMore, errors = [] } = view;
  const body = html`<h1>${BROKEN_LINKS_TITLE}</h1>
${errorList(tieProblems(errors, {}), html``)}<p>The site checks its links to other sites every few weeks. A link is listed here after several checks on different days found nothing. Some sites turn automatic checks away, so open the link before you change a page.</p>
${
  links.length
    ? html`<ol class="recent-list">${links.map((link) => item(ctx, link))}</ol>`
    : html`<p class="empty">No broken links found.</p>`
}
${hasMore ? html`<p class="hint">There are more broken links. They show up here once these are fixed.</p>\n` : ''}`;
  return appLayout(ctx, { title: BROKEN_LINKS_TITLE, path: BROKEN_LINKS_PATH, body });
}

function item(ctx: AppContext, link: BrokenLink): RawHtml {
  const { id, address, problem, failingSince, checkedAt, pages, pageCount } = link;
  const more = pageCount - pages.length;
  const short =
    address.length > ADDRESS_IN_BUTTON ? `${address.slice(0, ADDRESS_IN_BUTTON)}…` : address;
  const time = (iso: string) => html`<time datetime="${iso}">${formatDate(iso, ctx.config)}</time>`;
  return html`<li><p>${externalLink(ctx, address, address, { isFromUser: true })}</p>
<p>${PROBLEMS[problem]}</p>
<span class="recent-meta">Broken since ${time(failingSince)}, last checked ${time(checkedAt)}</span>
<ul>${pages.map(({ slug, title }) => html`<li><a href="${editPath(slug)}">Edit “${title}”</a></li>`)}${more > 0 ? html`<li>and ${more.toLocaleString('en-US')} more ${more === 1 ? 'page' : 'pages'}</li>` : ''}</ul>
<form method="post" action="${BROKEN_LINKS_PATH}">
${csrfField(ctx)}
<button class="button-secondary" type="submit" name="works" value="${id}">This link works<span class="visually-hidden">: ${short}</span></button>
</form></li>`;
}
