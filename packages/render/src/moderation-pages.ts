import type { AppContext } from './app-layout.js';
import { appLayout } from './app-layout.js';
import { html } from './html.js';
import type { Moderation } from './moderation-menu.js';
import { MODERATION_PATH, MODERATION_TITLE, moderationParts } from './moderation-menu.js';

/** The overview at `/admin`: every part that the account may use, and what waits there. */
export function renderModeration(ctx: AppContext, may: Moderation): string {
  const body = html`<h1>${MODERATION_TITLE}</h1>
<ul class="card-list">${moderationParts(ctx, may).map(
    ({ path, title, about, waiting }) => html`<li>
<a href="${path}">${title}</a>
${waiting === null ? '' : html`<span class="count">${waiting === 0 ? 'Nothing waiting' : `${waiting.toLocaleString('en-US')} waiting`}</span>\n`}<p>${about}</p>
</li>`,
  )}</ul>`;
  return appLayout(ctx, { title: MODERATION_TITLE, path: MODERATION_PATH, body });
}
