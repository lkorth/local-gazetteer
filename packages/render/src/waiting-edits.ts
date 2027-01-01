import type { RevisionSummary } from '@local-gazetteer/core';
import type { AppContext } from './app-layout.js';
import { formatDateTime } from './context.js';
import type { HtmlValue, RawHtml } from './html.js';
import { html } from './html.js';
import { REVIEW_PATH } from './moderation-menu.js';
import { historyPath } from './pages.js';
import { revisionPath } from './paths.js';

/** What the editor and the history say about the edits that wait for review (decision 0008). */

export const STATUS_LABELS: Readonly<Record<RevisionSummary['status'], string>> = {
  published: 'Published',
  pending: 'Waiting for review',
  rejected: 'Rejected',
  reverted: 'Reverted',
};

/** The status of an edit in words. Nobody reviews an edit whose author sent a newer version. */
export function statusLabel({
  status,
  replaced,
  combinedAs,
}: Pick<RevisionSummary, 'status' | 'replaced' | 'combinedAs'>) {
  if (combinedAs) return 'Approved with newer changes';
  return replaced ? 'Replaced by a newer version' : STATUS_LABELS[status];
}

/** What people read in place of a hidden version. */
export const VERSION_HIDDEN = 'A moderator hid this version.';

/** How an edit and the version in which it went live with newer changes belong together. */
export function combinedNote({
  slug,
  combines,
  combinedAs,
}: Pick<RevisionSummary, 'slug' | 'combines' | 'combinedAs'>): RawHtml | '' {
  if (combines)
    return html`<p class="history-note">The page had changed after this edit was sent, so a reviewer approved it together with the newer changes. <a href="${revisionPath(slug, combines)}">See the edit as it was sent</a></p>\n`;
  if (combinedAs)
    return html`<p class="history-note">A reviewer approved this edit together with newer changes to the page. <a href="${revisionPath(slug, combinedAs)}">See the version that went live</a></p>\n`;
  return '';
}

/** The edits of a page that wait while someone has its editor open. */
export interface EditorWaiting {
  /** The visitor's own edit, if the form started from it. */
  own: RevisionSummary | null;
  /** The edits of other people that a reviewer can still approve, newest first. */
  others: readonly RevisionSummary[];
  /** The ones that were made before the page changed. */
  outdated: readonly RevisionSummary[];
  /** True if an edit by the visitor goes live without a review. */
  goesLive: boolean;
  /** True if the visitor may review the edits of this page. */
  mayReview: boolean;
}

export function waitingNotices(ctx: AppContext, waiting: EditorWaiting): RawHtml {
  const { own } = waiting;
  return html`${own ? ownNotice(ctx, own, waiting.goesLive) : ''}${othersNotice(ctx, waiting)}`;
}

function ownNotice(ctx: AppContext, own: RevisionSummary, goesLive: boolean): RawHtml {
  return html`<div class="notice">
<p class="notice-title">Your edit is waiting for review</p>
<p>You sent it ${sentAt(ctx, own)}. This form opened with that edit, so you can keep working on it. <a href="${revisionPath(own.slug, own.id)}">See what you changed</a></p>
<p>${goesLive ? 'If you publish a new version, it goes live right away, and nobody has to review the old one.' : 'If you publish a new version, reviewers get that one instead.'}</p>
</div>
`;
}

function othersNotice(
  ctx: AppContext,
  { others, outdated, goesLive, mayReview }: EditorWaiting,
): RawHtml | '' {
  // An outdated edit matters only if there is no other one.
  const shown = others.length ? others : outdated;
  const [first] = shown;
  if (!first) return '';
  const isOne = shown.length === 1;
  const which = isOne
    ? html`${first.authorName} sent it ${sentAt(ctx, first)}. <a href="${revisionPath(first.slug, first.id)}">Read the edit by ${first.authorName}</a>`
    : html`<a href="${historyPath(first.slug)}">See the edits in the page history</a>`;
  const review = html` You can also <a href="${REVIEW_PATH}">review ${isOne ? 'it' : 'them'} first</a>.`;
  const effect: HtmlValue = !others.length
    ? `The page has changed since, so reviewers can approve ${isOne ? 'it' : 'them'} only together with the newer changes.`
    : goesLive
      ? html`If you publish a change to the same part of the page before ${isOne ? 'it’s' : 'they’re'} reviewed, nobody can approve ${isOne ? 'it' : 'them'} any more, so add what’s worth keeping to yours.${mayReview ? review : ''}`
      : `If your edit changes the same part of the page, reviewers can approve only one of the ${isOne ? 'two' : 'edits'}.`;
  return html`<div class="notice">
<p class="notice-title">${isOne ? 'Someone else’s edit is waiting for review' : `${shown.length} edits by other people are waiting for review`}</p>
<p>${which}</p>
<p>${effect}</p>
</div>
`;
}

/** Works after "sent it", also with the words that the reader script puts here. */
export function sentAt(ctx: AppContext, { createdAt }: RevisionSummary): RawHtml {
  return html`<time datetime="${createdAt}" data-relative>${formatDateTime(createdAt, ctx.config)}</time>`;
}
