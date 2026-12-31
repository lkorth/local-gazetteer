import type { AppContext, Problem } from './app-layout.js';
import { csrfField, reasonField } from './app-layout.js';
import { formatDateTime } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';

/** What the pages where people decide about a question or an answer share (decision 0027). */

/** A decision with a heading and a form of its own. */
export function decisionForm(
  ctx: AppContext,
  form: {
    /** Where the form goes. */
    path: string;
    action: string;
    /** On the heading and on the button. */
    title: string;
    about: string;
    version: string;
    /** Left out for a decision without one. */
    reason?: { value: string; problems: readonly Problem[] };
  },
): RawHtml {
  const { action, reason, title } = form;
  return html`<section>
<h2>${title}</h2>
<p>${form.about}</p>
<form class="form" method="post" action="${form.path}">
${csrfField(ctx)}
<input type="hidden" name="version" value="${form.version}">
<input type="hidden" name="action" value="${action}">
${reason ? reasonField(reasonId(action), reason.value, reason.problems, 'moderators') : ''}
<div class="form-actions"><button class="button-primary" type="submit">${title}</button></div>
</form>
</section>
`;
}

/** The id of the field for the reason of this decision. */
export const reasonId = (action: string) => `q-reason-${action}`;

/** Approves or rejects what waits. In the queue, `hiddenName` says which item the buttons are for. */
export function reviewForm(
  ctx: AppContext,
  form: { path: string; version: number; name: string; hiddenName?: string },
): RawHtml {
  // In the queue the buttons look like those of the edits and photos next to them.
  const name =
    form.hiddenName === undefined
      ? ` ${form.name}`
      : html`<span class="visually-hidden"> ${form.name} (${form.hiddenName})</span>`;
  return html`<form class="form-actions form-actions--apart" method="post" action="${form.path}">
${csrfField(ctx)}
<input type="hidden" name="version" value="${form.version}">
<button class="button-primary" type="submit" name="action" value="approve">Approve${name}</button>
<button type="submit" name="action" value="reject">Reject${name}</button>
</form>`;
}

/** The decisions so far, newest first. `done` has the words for each step. */
export function pastChanges<Step extends string>(
  ctx: AppContext,
  changes: readonly { step: Step; actorName: string; at: string; reason: string }[],
  done: Record<Step, string>,
): RawHtml {
  return html`<section>
<h2>Past changes</h2>
${
  changes.length
    ? html`<ol class="recent-list">${changes.map((c) => html`<li><p>${c.actorName} ${done[c.step]}.</p>${c.reason ? html`<p>${c.reason}</p>` : ''} <span class="recent-meta"><time datetime="${c.at}" data-relative>${formatDateTime(c.at, ctx.config)}</time></span></li>`)}</ol>`
    : html`<p class="empty">No changes yet.</p>`
}
</section>`;
}

/** The links to the pages before and after this one. `what` is what the list holds. */
export function pageLinks(
  to: (page: number) => string,
  { page, hasNext }: { page: number; hasNext: boolean },
  what: string,
): RawHtml | '' {
  if (page === 1 && !hasNext) return '';
  return html`<p class="editor-links">${page > 1 ? html`<a href="${to(page - 1)}">Newer ${what}</a> ` : ''}${hasNext ? html`<a href="${to(page + 1)}">Older ${what}</a>` : ''}</p>`;
}

/** The start of a long text, for a title or a link. */
export function shortText(text: string): string {
  // Whole characters, so that no emoji is cut in two.
  const characters = [...text.replace(/\s+/g, ' ')];
  if (characters.length <= 60) return characters.join('');
  const cut = characters.slice(0, 60).join('');
  const space = cut.lastIndexOf(' ');
  return `${cut.slice(0, space > 30 ? space : undefined)}…`;
}
