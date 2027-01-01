import type { RevisionSummary, VersionChange, VersionStep } from '@local-gazetteer/core';
import type { AppContext, Problem } from './app-layout.js';
import {
  REASON_PROBLEMS,
  appLayout,
  csrfField,
  errorList,
  fieldState,
  reasonField,
  tieProblems,
} from './app-layout.js';
import { formatDateTime } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { hideVersionPath } from './moderation-menu.js';
import { editPath, historyPath } from './pages.js';
import { revisionPath } from './paths.js';
import { protectedPath } from './protection-pages.js';
import { VERSION_HIDDEN, statusLabel } from './waiting-edits.js';

/** The page where moderators hide versions of a page, and admins show them again (decision 0031). */

/** A version that the form offers. */
export interface OfferedVersion extends RevisionSummary {
  isTicked: boolean;
  /**
   * Set if only its text led to this version: the line that it has too, or null for a copy of another
   * version.
   */
  found?: string | null;
}

/** The lines that the version added and that the page still has. */
export type LinesOnPage =
  | { kind: 'lines'; lines: readonly string[] }
  /** The version or the one before it is hidden, so the site can't compare them for a moderator. */
  | { kind: 'unknown' }
  /** The version never went live. */
  | { kind: 'never-live' };

/** What one form of this page sent, shown again after a problem. */
export interface SentHiding {
  action: 'hide' | 'show' | 'read';
  reason: string;
  errors: readonly string[];
}

export interface HideVersionView {
  slug: string;
  title: string;
  /** Null for a page that is not published. */
  pagePath: string | null;
  revision: RevisionSummary;
  isCurrent: boolean;
  /** The versions that can be hidden, in the order in which they were sent. */
  offered: readonly OfferedVersion[];
  /** The ones in the same range that are hidden already. */
  alreadyHidden: readonly RevisionSummary[];
  linesOnPage: LinesOnPage;
  /** What the form for hiding carries, to find out if something changed. */
  state: string;
  /** Who hid this version, showed it again or read its hidden text, newest first. */
  changes: readonly VersionChange[];
  /** The text of a hidden version, right after an admin asked for it. */
  text?: { source: string; summary: string };
  /** True for a hidden version if the visitor may ask for its text. */
  mayRead?: boolean;
  /** What the form for showing it again carries. Left out if the visitor may not do that. */
  showAgain?: { state: string };
  sent?: SentHiding;
}

const REASON_ID = { hide: 'h-reason', show: 's-reason' } as const;
const NO_DETAILS = 'Don’t repeat the details that you’re hiding.';

/** More lines than this start folded. */
const LINES_SHOWN = 10;
/** A longer line of another version is cut. The moderator can open the version. */
const FOUND_SHOWN = 120;

const STEPS: Record<VersionStep, string> = {
  hide: 'hid this version',
  show: 'showed this version again',
  read: 'read the hidden text',
};

export function renderHideVersion(ctx: AppContext, view: HideVersionView): string {
  const { revision, sent } = view;
  const title = revision.hidden
    ? 'This version is hidden'
    : view.isCurrent
      ? 'You can’t hide the current version'
      : 'Hide this version';
  const problems = tieProblems(sent?.errors ?? [], {
    ...(sent?.action !== 'read' && { [REASON_ID[sent?.action ?? 'hide']]: REASON_PROBLEMS }),
    'h-versions': /^Choose at least one version/,
  });
  const forms = html`${view.offered.length ? hideForm(ctx, view, problems) : ''}${view.showAgain ? showForm(ctx, view, view.showAgain.state, problems) : ''}`;
  const body = html`<p class="editor-links">${view.pagePath ? html`<a href="${view.pagePath}">${view.title}</a> ` : html`<span>${view.title}</span> `}<a href="${historyPath(view.slug)}">History</a></p>
<h1>${title}</h1>
<p class="recent-meta"><a href="${revisionPath(view.slug, revision.id)}">Version from ${formatDateTime(revision.createdAt, ctx.config)}</a> by ${revision.authorName}. ${statusLabel(revision)}.</p>
${errorList(problems, forms)}
${about(ctx, view)}${forms}${
    view.changes.length
      ? html`<section>
<h2>Past changes</h2>
<ol class="recent-list">${view.changes.map((c) => html`<li><p>${c.actorName} ${STEPS[c.step]}.</p>${c.reason ? html`<p>${c.reason}</p>` : ''} <span class="recent-meta"><time datetime="${c.at}" data-relative>${formatDateTime(c.at, ctx.config)}</time></span></li>`)}</ol>
</section>`
      : ''
  }`;
  return appLayout(ctx, { title, path: hideVersionPath(revision.id), body });
}

/** What the visitor should know before the forms. */
function about(ctx: AppContext, view: HideVersionView): RawHtml {
  const { revision, text, mayRead } = view;
  if (view.isCurrent)
    return html`<p>Readers see this version on the page. If it has something that nobody should read, <a href="${editPath(view.slug)}">edit the page</a> and take it out first. Then open this version in the <a href="${historyPath(view.slug)}">history</a> and hide it.</p>\n`;
  if (!revision.hidden) return html``;
  return html`<p>The history still says when this version was made and by whom, but nobody can read its text there. Only admins can read it or show it again.</p>
${
  text
    ? html`<section>
<h2>Hidden text</h2>
${text.summary ? html`<p>Description of the change: ${text.summary}</p>\n` : ''}<div class="form"><div class="field">
<label for="hidden-text">Text of this version</label>
<textarea id="hidden-text" rows="12" readonly>
${text.source}</textarea>
</div></div>
</section>\n`
    : mayRead
      ? html`<form class="form" method="post" action="${hideVersionPath(revision.id)}">
${csrfField(ctx)}
<input type="hidden" name="action" value="read">
<p class="hint" id="read-hint">Moderators and admins can see below who read it and when.</p>
<div class="form-actions"><button type="submit" aria-describedby="read-hint">Read the hidden text</button></div>
</form>\n`
      : ''
}`;
}

function hideForm(ctx: AppContext, view: HideVersionView, problems: readonly Problem[]): RawHtml {
  const { revision, offered, alreadyHidden, sent } = view;
  const button = offered.length === 1 ? 'Hide this version' : 'Hide the checked versions';
  const waits = offered.some((v) => v.status === 'pending' && !v.replaced);
  return html`${revision.hidden ? html`<h2>Hide more versions</h2>\n` : ''}${linesOnPage(view)}<form class="form" method="post" action="${hideVersionPath(revision.id)}">
${csrfField(ctx)}
<input type="hidden" name="action" value="hide">
<input type="hidden" name="state" value="${view.state}">
<fieldset class="field" id="h-versions"${fieldState(problems, 'h-versions', 'h-versions-hint')}>
<legend>Versions to hide</legend>
<p class="hint" id="h-versions-hint">${
    revision.status === 'published'
      ? 'Every version has the whole text of the page, so the later ones can have the same details.'
      : revision.combinedAs
        ? 'This edit went live together with newer changes, so that version and the later ones can have the same details. Other edits by the same person can too.'
        : 'These are the edits of this page that the same person sent and that never went live.'
  }${offered.some((v) => v.found !== undefined) ? ' The list also has every other version with a line from this one.' : ''} Uncheck a version only if you know that it’s fine.${waits ? ' An edit that’s waiting for review is rejected when you hide it.' : ''}</p>
${offered.map(
  (v) => html`<input type="hidden" name="listed" value="${v.id}">
<label class="check"><input type="checkbox" name="version" value="${v.id}"${v.isTicked ? html` checked` : ''}> <span>${formatDateTime(v.createdAt, ctx.config)} by ${v.authorName}${v.status === 'published' ? '' : ` (${statusLabel(v).toLowerCase()})`}</span></label>
<p class="hint">${v.summary ? `“${v.summary}” ` : ''}${foundBy(v, revision)}<a href="${revisionPath(v.slug, v.id)}" aria-label="Read this version from ${formatDateTime(v.createdAt, ctx.config)} by ${v.authorName}">Read this version</a></p>
`,
)}</fieldset>
${alreadyHidden.length ? html`<p>Hidden already: ${alreadyHidden.map((v, i) => html`${i ? ', ' : ''}<a href="${hideVersionPath(v.id)}">${formatDateTime(v.createdAt, ctx.config)}</a>`)}.</p>\n` : ''}<p>People can’t read or compare a hidden version, or restore it. Its author can’t either. Only admins can read it or show it again. Nothing is deleted: the text stays in the site’s database. Search engines and people’s devices can still have a copy.</p>
${reasonField(REASON_ID.hide, sent?.action === 'hide' ? sent.reason : '', problems, 'moderators', NO_DETAILS)}
<div class="form-actions"><button class="button-primary" type="submit">${button}</button></div>
</form>
`;
}

/**
 * Why a version is in the list that has nothing else to do with this one. A moderator can't read a
 * hidden version, so its lines aren't named.
 */
function foundBy({ found }: OfferedVersion, revision: RevisionSummary): string {
  if (found === undefined) return '';
  if (found === null) return 'Has the same text as another version of this list. ';
  if (revision.hidden) return 'Has a line from this version too. ';
  const line = found.length > FOUND_SHOWN ? `${found.slice(0, FOUND_SHOWN).trimEnd()}…` : found;
  return `Has this line too: “${line}” `;
}

/** Hiding doesn't change the page, so this says what may still be there. */
function linesOnPage({ slug, linesOnPage: found }: HideVersionView): RawHtml | '' {
  if (found.kind === 'never-live') return '';
  const edit = html`<a href="${editPath(slug)}">edit the page</a>`;
  if (found.kind === 'unknown')
    return html`<div class="notice"><p>Hiding a version doesn’t change the page. The site can’t check here what the page still has from this version, because a version that it needs for that is hidden. Read the page first, and ${edit} if it has something that nobody should read.</p></div>\n`;
  const { lines } = found;
  if (!lines.length)
    return html`<div class="notice"><p>Hiding a version doesn’t change the page. None of the lines that this version added is on the page as it was, but a part of one can be in a line that changed since. If you’re not sure, read the page first.</p></div>\n`;
  const list = html`<ul>${lines.map((line) => html`<li>${line}</li>`)}</ul>`;
  const isOne = lines.length === 1;
  return html`<div class="notice notice--warning"><p class="notice-title">${isOne ? 'The page still has a line from this version' : `The page still has ${lines.length} lines from this version`}</p>
<p>Hiding a version doesn’t change the page. If ${isOne ? 'this line' : 'one of these lines'} has something that nobody should read, ${edit} first.</p>
${lines.length > LINES_SHOWN ? html`<details>\n<summary>Show the lines</summary>\n${list}\n</details>` : list}</div>
`;
}

function showForm(
  ctx: AppContext,
  { revision, sent }: HideVersionView,
  state: string,
  problems: readonly Problem[],
): RawHtml {
  return html`<h2>Show this version again</h2>
<p>${revision.status === 'rejected' ? 'Its author and the reviewers can read it then, like any other rejected edit. It stays rejected.' : `Everyone can read it in the history then${revision.combinedAs ? '' : ', and restore it'}. Other hidden versions stay hidden.`}</p>
<form class="form" method="post" action="${hideVersionPath(revision.id)}">
${csrfField(ctx)}
<input type="hidden" name="action" value="show">
<input type="hidden" name="state" value="${state}">
${reasonField(REASON_ID.show, sent?.action === 'show' ? sent.reason : '', problems, 'moderators')}
<div class="form-actions"><button type="submit">Show this version</button></div>
</form>
`;
}

/** After showing a version again, if stored pages don't have its description yet. */
export function renderVersionShown(ctx: AppContext, { id, slug }: RevisionSummary): string {
  const title = 'The version is visible again';
  const body = html`<h1>${title}</h1>
<p>The home page and the recent changes can still be missing the description of the change. The site updates them automatically, usually within an hour.</p>
<p class="editor-links"><a href="${historyPath(slug)}">Back to the history</a> <a href="${hideVersionPath(id)}">See this version</a></p>`;
  return appLayout(ctx, { title, path: hideVersionPath(id), body });
}

/** What happened after hiding, and what the site can't do. */
export function renderVersionsHidden(
  ctx: AppContext,
  view: {
    slug: string;
    revisionId: string;
    count: number;
    isPublished: boolean;
    /** True if stored pages still show a summary of a hidden version. */
    followsLater: boolean;
  },
): string {
  const title = view.count === 1 ? 'The version is hidden' : `${view.count} versions are hidden`;
  const body = html`<h1>${title}</h1>
<p>Search engines and people’s devices can still have a copy. The site can’t take those back.</p>
${view.followsLater ? html`<p>The home page and the recent changes can still show the description of a hidden change. The site updates them automatically, usually within an hour.</p>\n` : ''}${view.isPublished ? html`<p>If someone could put the same details back, <a href="${protectedPath(view.slug)}">protect the page</a>.</p>\n` : ''}<p class="editor-links"><a href="${historyPath(view.slug)}">Back to the history</a> <a href="${hideVersionPath(view.revisionId)}">See the version you hid</a></p>`;
  return appLayout(ctx, { title, path: hideVersionPath(view.revisionId), body });
}

/** In place of the text of a hidden version. */
export const hiddenNote = html`<p class="empty">${VERSION_HIDDEN} Its text and its description can’t be shown.</p>`;
