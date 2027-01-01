import type { AppContext, Problem } from './app-layout.js';
import { appLayout, csrfField, errorList } from './app-layout.js';
import { formatDateTime } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { privacyPage } from './layout.js';
import { UPDATE_PATH, UPDATE_TITLE } from './moderation-menu.js';
import { editPath } from './pages.js';

/** The page where an admin has every page of the site rendered again (decision 0033). */

/** The update that runs, or the last one. */
export interface SiteUpdate {
  /** Names this update. The form sends it back. */
  run: string;
  isRunning: boolean;
  /** How many pages it had at the start. 0 while the site still counts them. */
  total: number;
  /** How many of them nobody has started on. */
  left: number;
  /** Null if the audit log doesn't have the start any more, and so for the person. */
  startedAt: string | null;
  startedBy: string | null;
  finishedAt: string | null;
  /** True if the design or the settings have changed since it started. */
  isOutdated: boolean;
}

export interface UpdatePagesView {
  /** Null if there was no update yet. */
  update: SiteUpdate | null;
  /** Pages that couldn't be updated yet, or that an edit changed a moment ago. */
  waiting: number;
  /** True if the footer links to a privacy page that nobody has written yet. */
  lacksPrivacyPage?: boolean;
  errors?: readonly string[];
  /** Pages that readers can't open, because the site uses their web addresses itself. */
  unreachable?: readonly string[];
}

const number = (n: number) => n.toLocaleString('en-US');
const pages = (n: number) => `${number(n)} ${n === 1 ? 'page' : 'pages'}`;

export function renderUpdatePages(ctx: AppContext, view: UpdatePagesView): string {
  const { update, errors = [], unreachable = [] } = view;
  const isRunning = update?.isRunning ?? false;
  const form = html`<form class="form" method="post" action="${UPDATE_PATH}">
${csrfField(ctx)}
<input type="hidden" name="run" value="${update?.run ?? ''}">
<div class="form-actions"><button class="${isRunning ? 'button-secondary' : 'button-primary'}" type="submit">${isRunning ? 'Start again from the beginning' : UPDATE_TITLE}</button></div>
</form>`;
  const problems = [
    ...errors,
    ...unreachable.map(
      (slug) =>
        `Nobody can open the page “${slug}” anymore, because the site now uses the web address /${slug} itself. Ask the person who runs the server to move it, then start the update again.`,
    ),
  ].map((text): Problem => ({ text, fields: [] }));
  const body = html`<h1>${UPDATE_TITLE}</h1>
${errorList(problems, form)}${view.lacksPrivacyPage ? missingPrivacyPage(ctx) : ''}${isRunning && update ? progress(ctx, update, form) : idle(ctx, view, form)}`;
  return appLayout(ctx, { title: UPDATE_TITLE, path: UPDATE_PATH, body });
}

/** An admin comes here after a change of the settings, so this is where a missing page shows. */
function missingPrivacyPage({ config }: AppContext): RawHtml | '' {
  const { slug } = config.site.privacyPage ?? {};
  const page = privacyPage(config);
  return slug && page
    ? html`<div class="notice"><p>Every page links to “${page.label}” at <code>${page.path}</code>, but that page doesn’t exist yet. <a href="${editPath(slug)}">Write the page “${page.label}”</a></p></div>\n`
    : '';
}

function progress(ctx: AppContext, update: SiteUpdate, form: RawHtml): RawHtml {
  const { total, left } = update;
  const state =
    total === 0
      ? 'The update has started.'
      : left > 0
        ? `${number(total - left)} of ${pages(total)} done.`
        : `All ${pages(total)} are done. The site is finishing up: it’s updating the search and removing old pages.`;
  return html`<div class="notice" role="status"><p>${state}</p></div>
<p>${startedBy(ctx, update)}You can close this page. The update continues on its own, and people can read and edit as usual.</p>
<p class="editor-links"><a href="${UPDATE_PATH}">Check the progress</a></p>
<section>
<h2>Start again</h2>
<p>${update.isOutdated ? 'The design or the settings have changed since this update started, so start it again.' : 'Do this if the site got a new version or was restored from a backup after this update started.'}</p>
${form}
</section>`;
}

function idle(ctx: AppContext, view: UpdatePagesView, form: RawHtml): RawHtml {
  const { update, waiting } = view;
  return html`${
    update?.isOutdated
      ? html`<div class="notice"><p>The design or the settings of the site have changed since the last update, and some pages may still look the old way.</p></div>\n`
      : ''
  }<p>The site keeps a finished copy of each page so that it opens quickly. An edit updates the copies that it changes. Update all of them:</p>
<ul>
<li>when the site gets a new version, a new design or other settings</li>
<li>when the site was restored from a backup</li>
</ul>
<p>The texts, the photos and the history stay as they are. People can read and edit as usual, and see the old copy of a page until the new one is ready. A large site can take several minutes.</p>
${form}
${update ? lastUpdate(ctx, update, waiting) : ''}`;
}

function lastUpdate(ctx: AppContext, update: SiteUpdate, waiting: number): RawHtml {
  const result = waiting
    ? `${waiting === 1 ? 'One page is' : `${number(waiting)} pages are`} still waiting for an update. The site tries again automatically.`
    : 'Every page is up to date.';
  return html`<section>
<h2>Last update</h2>
<p>${startedBy(ctx, update)}${update.finishedAt ? html`Finished <time datetime="${update.finishedAt}" data-relative>${formatDateTime(update.finishedAt, ctx.config)}</time>, with ${pages(update.total)}.` : ''}</p>
${update.isOutdated && !waiting ? '' : html`<p>${result}</p>\n`}</section>`;
}

function startedBy(ctx: AppContext, { startedAt, startedBy: name }: SiteUpdate): RawHtml | '' {
  if (startedAt === null) return '';
  return html`Started${name === null ? '' : ` by ${name}`} <time datetime="${startedAt}" data-relative>${formatDateTime(startedAt, ctx.config)}</time>. `;
}
