import type { AppContext } from './app-layout.js';
import { appLayout } from './app-layout.js';
import { html } from './html.js';
import type { Moderation } from './moderation-menu.js';
import {
  MODERATION_PATH,
  MODERATION_TITLE,
  UPDATE_PATH,
  UPDATE_TITLE,
  moderationParts,
} from './moderation-menu.js';

/**
 * The overview at `/admin`: every part that the account may use, and what waits there. With
 * `isOutdated`, it reminds an admin to update all pages.
 */
export function renderModeration(
  ctx: AppContext,
  may: Moderation,
  { isOutdated = false } = {},
): string {
  const body = html`<h1>${MODERATION_TITLE}</h1>
${isOutdated ? html`<div class="notice"><p>The design or the settings of the site have changed, and some pages may still look the old way. <a href="${UPDATE_PATH}">${UPDATE_TITLE}</a></p></div>\n` : ''}<ul class="card-list">${moderationParts(
    ctx,
    may,
  ).map(
    ({ path, title, about, waiting }) => html`<li>
<a href="${path}">${title}</a>
${waiting === null ? '' : html`<span class="count">${waiting === 0 ? 'Nothing waiting' : `${waiting.toLocaleString('en-US')} waiting`}</span>\n`}<p>${about}</p>
</li>`,
  )}</ul>`;
  return appLayout(ctx, { title: MODERATION_TITLE, path: MODERATION_PATH, body });
}
