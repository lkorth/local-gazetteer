import type { PageProtection, ProtectedPage, ProtectionChange } from '@local-gazetteer/core';
import type { AppContext, Problem } from './app-layout.js';
import {
  REASON_PROBLEMS,
  appLayout,
  csrfField,
  errorList,
  reasonField,
  tieProblems,
} from './app-layout.js';
import { formatDateTime } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { PROTECTED_ABOUT, PROTECTED_PATH, PROTECTED_TITLE } from './moderation-menu.js';
import { historyPath } from './pages.js';

/** The pages under `/admin/protected`: which pages are protected, and the form (decision 0023). */

/** The address of the form for one page. */
export function protectedPath(slug: string): string {
  return `${PROTECTED_PATH}/${slug}`;
}

export function renderProtectedPages(ctx: AppContext, pages: readonly ProtectedPage[]): string {
  const body = html`<h1>${PROTECTED_TITLE}</h1>
<p>${PROTECTED_ABOUT} To protect a page, open its history and choose “Protection”.</p>
${
  pages.length
    ? html`<ol class="recent-list">${pages.map(({ slug, title, change }) => html`<li><p><a href="${protectedPath(slug)}">${title}</a></p>${change ? changeDetails(ctx, change, `By ${change.actorName}, `) : ''}</li>`)}</ol>`
    : html`<p class="empty">No pages are protected.</p>`
}`;
  return appLayout(ctx, { title: PROTECTED_TITLE, path: PROTECTED_PATH, body });
}

/** What a moderator sent, shown again after a problem. */
export interface SentProtectionForm {
  /** "true" to protect the page, or "false". */
  needsApproval: string;
  reason: string;
  /** The version of the protection that the form carries. */
  version: string;
  errors: readonly string[];
}

export interface ProtectionView {
  page: PageProtection;
  /** The path readers use for the page. */
  pagePath: string;
  /** The latest changes of the protection, newest first. */
  changes: readonly ProtectionChange[];
  /** True if older changes exist than the ones in `changes`. */
  hasOlderChanges: boolean;
  sent?: SentProtectionForm;
}

/** The protection of one page: what it is now, the form that changes it, and the past changes. */
export function renderProtection(ctx: AppContext, view: ProtectionView): string {
  const { page, sent } = view;
  const title = `Protection of “${page.title}”`;
  const problems = protectionProblems(sent?.errors);
  const form = protectionForm(ctx, {
    slug: page.slug,
    // Always the opposite of what the page has, whatever an old form asked for.
    protect: !page.needsApproval,
    reason: sent?.reason ?? '',
    version: sent?.version ?? page.version,
    problems,
  });
  const body = html`<h1>${title}</h1>
<p class="editor-links"><a href="${view.pagePath}">View the page</a> <a href="${historyPath(page.slug)}">History</a></p>
${errorList(problems, form)}
<p>${
    page.needsApproval
      ? 'This page is protected. Edits by new and trusted accounts need approval from a moderator or an admin.'
      : 'This page isn’t protected. Only the first edits of new accounts need review.'
  }</p>
<p>${
    page.needsApproval
      ? 'If you stop protecting it, edits by trusted accounts go live right away again. Edits already waiting for review stay in the review queue, and trusted editors can review them too.'
      : 'If you protect it, edits by new and trusted accounts need approval from a moderator or an admin. That includes edits already waiting for review. Edits by moderators and admins go live right away.'
  }</p>
${form}
<section>
<h2>Past changes</h2>
${
  view.changes.length
    ? html`<ol class="recent-list">${view.changes.map((c) => html`<li><p>${c.actorName} ${c.needsApproval ? 'protected the page' : 'stopped protecting the page'}.</p>${changeDetails(ctx, c)}</li>`)}</ol>`
    : html`<p class="empty">No changes yet.</p>`
}
${view.hasOlderChanges ? html`<p class="hint">Older changes aren’t shown. The audit log in the database has them.</p>\n` : ''}</section>`;
  return appLayout(ctx, { title, path: protectedPath(page.slug), body });
}

/** For a moderator who is signed out: the form they sent, with nothing about the page. */
export function renderUnsavedProtection(
  ctx: AppContext,
  view: SentProtectionForm & { slug: string },
): string {
  const title = 'Your change wasn’t saved';
  const problems = protectionProblems(view.errors);
  const { slug, reason, version } = view;
  const protect = view.needsApproval === 'true';
  const form = protectionForm(ctx, { slug, protect, reason, version, problems });
  const body = html`<h1>${title}</h1>
${errorList(problems, form)}
${form}`;
  return appLayout(ctx, { title, path: protectedPath(slug), body });
}

const protectionProblems = (errors: readonly string[] = []) =>
  tieProblems(errors, { 'p-reason': REASON_PROBLEMS });

function protectionForm(
  ctx: AppContext,
  form: {
    slug: string;
    protect: boolean;
    reason: string;
    version: string;
    problems: readonly Problem[];
  },
): RawHtml {
  return html`<form class="form" method="post" action="${protectedPath(form.slug)}">
${csrfField(ctx)}
<input type="hidden" name="version" value="${form.version}">
<input type="hidden" name="needs_approval" value="${String(form.protect)}">
${reasonField('p-reason', form.reason, form.problems, 'moderators')}
<div class="form-actions"><button class="button-primary" type="submit">${form.protect ? 'Protect this page' : 'Stop protecting this page'}</button></div>
</form>`;
}

function changeDetails(ctx: AppContext, change: ProtectionChange, before = ''): RawHtml {
  return html`<p>${change.reason}</p> <span class="recent-meta">${before}<time datetime="${change.at}" data-relative>${formatDateTime(change.at, ctx.config)}</time></span>`;
}
