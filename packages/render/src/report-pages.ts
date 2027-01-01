import type {
  Report,
  ReportAction,
  ReportDecision,
  ReportFormFields,
  ReportGroup,
  ReportReason,
  ReportSubject,
} from '@local-gazetteer/core';
import {
  CLOSED_REPORT_DAYS,
  EMPTY_REPORT_FORM,
  MAX_REPORT_LENGTH,
  REPORT_PATH,
  REPORT_REASONS,
  photoPath,
  questionPath,
  routesFor,
  wordsFromSlug,
} from '@local-gazetteer/core';
import { answerText } from './answer-pages.js';
import type { AppContext } from './app-layout.js';
import { appLayout, csrfField, errorList, fieldState, tieProblems } from './app-layout.js';
import type { RenderContext } from './context.js';
import { formatDateTime } from './context.js';
import { pageLinks, shortText } from './decisions.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import {
  REPORTS_PATH,
  REVIEW_PATH,
  accountPath,
  hideVersionPath,
  moderatedQuestionPath,
} from './moderation-menu.js';
import { editPath, historyPath } from './pages.js';
import { revisionPath } from './paths.js';
import { moderatedPhotoPath } from './photo-pages.js';

/** How readers report a problem, and what moderators see of it (decision 0041). */

const REASONS: Readonly<Record<ReportReason, string>> = {
  wrong: 'Something is wrong or out of date',
  private: 'It shows private details about someone',
  harmful: 'It’s insulting, threatening or illegal',
  spam: 'It’s spam or advertising',
  copyright: 'It uses someone else’s work without permission',
  other: 'Something else',
};

const titleOf = ({ kind, title, pageSlug }: ReportSubject): string =>
  title ?? (kind === 'photo' ? 'A deleted photo' : wordsFromSlug(pageSlug ?? ''));

const pagePathOf = ({ config }: RenderContext, slug: string) => routesFor(config).pagePath(slug);

/** Where readers see it. */
function publicPath(ctx: RenderContext, { kind, target, pageSlug }: ReportSubject): string {
  switch (kind) {
    case 'page':
      return pagePathOf(ctx, target);
    case 'photo':
      return photoPath(target);
    case 'question':
      return questionPath(target);
    case 'version':
      return revisionPath(pageSlug ?? '', target);
  }
}

/** "the page “Elm Park”", with the address where readers see it. */
function subjectLink(ctx: RenderContext, subject: ReportSubject): RawHtml {
  const name = `“${shortText(titleOf(subject))}”`;
  const link = (words: string) => html`<a href="${publicPath(ctx, subject)}">${words}</a>`;
  switch (subject.kind) {
    case 'page':
      return html`the page ${link(name)}`;
    case 'photo':
      return html`the photo ${link(name)}`;
    case 'question':
      return html`the question ${link(name)}${subject.hasAnswers ? ' and its answers' : ''}`;
    case 'version':
      return html`${link(`the version from ${formatDateTime(subject.versionAt ?? '', ctx.config)}`)} of the page ${name}`;
  }
}

/** The fields that each problem is about. The words come from `checkReport` in core. */
const REPORT_PROBLEMS = {
  // The link leads to the first button, and the whole set names the problem.
  'r-wrong': /^Choose what the problem is\./,
  'r-reasons': /^Choose what the problem is\./,
  'r-text': /^Say what’s wrong |^Your report is too long\. /,
};

export interface ReportFormView {
  subject: ReportSubject;
  /** What someone typed, after a problem. */
  fields?: ReportFormFields;
  errors?: readonly string[];
}

export function renderReportForm(ctx: AppContext, view: ReportFormView): string {
  const { subject, fields = EMPTY_REPORT_FORM } = view;
  const title = `Report this ${subject.kind}`;
  const problems = tieProblems(view.errors ?? [], REPORT_PROBLEMS);
  const { contactEmail } = ctx.config.site;
  // A program that fills in every field gives itself away with the field "website". People never get to it.
  const form = html`<form class="form" method="post" action="${REPORT_PATH}" autocomplete="off">
${csrfField(ctx)}
<input type="hidden" name="${subject.kind}" value="${subject.target}">
<fieldset id="r-reasons" role="radiogroup"${fieldState(problems, 'r-reasons')}>
<legend>What’s the problem?</legend>
${REPORT_REASONS.map((reason) => html`<label class="check"><input type="radio" id="r-${reason}" name="reason" value="${reason}" required${fields.reason === reason ? html` checked` : ''}> <span>${REASONS[reason]}</span></label>\n`)}</fieldset>
<div class="field">
<label for="r-text">What should the moderators know?</label>
<p class="hint" id="r-text-hint">Say what’s wrong and where it is. Don’t repeat private details here.</p>
<textarea id="r-text" name="text" rows="5" required maxlength="${MAX_REPORT_LENGTH}"${fieldState(problems, 'r-text', 'r-text-hint')}>
${fields.text}</textarea>
</div>
<div class="visually-hidden" aria-hidden="true"><label for="r-website">Leave this field empty</label><input id="r-website" name="website" tabindex="-1" autocomplete="off"></div>
<p class="hint">Only moderators and admins read your report. ${
    ctx.account
      ? `They see your name, ${ctx.account.displayName}. You won’t get a message about what they decide.`
      : 'They can’t see who you are, so you won’t get an answer.'
  }${contactEmail ? html` If you need an answer, write to <a href="mailto:${contactEmail}">${contactEmail}</a>.` : ''}</p>
<div class="form-actions"><button class="button-primary" type="submit">Send report</button> <a href="${publicPath(ctx, subject)}">Cancel</a></div>
</form>`;
  const body = html`<h1>${title}</h1>
<p>You’re reporting ${subjectLink(ctx, subject)}.${subject.kind === 'page' ? html` If you know how to fix it, you can also <a href="${editPath(subject.target)}">edit the page</a> yourself.` : ''}</p>
<p>It can take a while until someone reads your report. If someone is in danger, call the emergency number first.</p>
${errorList(problems, form)}
${form}`;
  return appLayout(ctx, { title, path: REPORT_PATH, body });
}

/** `subject` is null if it isn't on the site anymore. */
export function renderReportSent(ctx: AppContext, subject: ReportSubject | null): string {
  const title = 'Thank you for your report';
  const body = html`<h1>${title}</h1>
<p>The moderators will look at it and decide what to do.</p>
${subject ? html`<p><a href="${publicPath(ctx, subject)}">Back to the ${subject.kind}</a></p>` : ''}`;
  return appLayout(ctx, { title, path: REPORT_PATH, body });
}

// For moderators and admins

/** What to do about it, with the tools that the site has. */
function tools({ kind, target, pageSlug }: ReportSubject): RawHtml {
  const edit = html`<a href="${editPath(pageSlug ?? '')}">Edit the page</a> <a href="${historyPath(pageSlug ?? '')}">History</a>`;
  switch (kind) {
    case 'page':
      return edit;
    case 'photo':
      return html`<a href="${moderatedPhotoPath(target)}">Moderate this photo</a>`;
    case 'question':
      return html`<a href="${moderatedQuestionPath(target)}">Moderate this question</a>`;
    case 'version':
      return html`<a href="${hideVersionPath(target)}">Hide this version</a> ${edit}`;
  }
}

/** What was reported, with the way to it for a moderator. Readers may not see a photo or a question anymore. */
function subjectHeading(ctx: AppContext, subject: ReportSubject): RawHtml {
  const { kind, target } = subject;
  const path =
    kind === 'photo'
      ? moderatedPhotoPath(target)
      : kind === 'question'
        ? moderatedQuestionPath(target)
        : publicPath(ctx, subject);
  return html`<a href="${path}">${shortText(titleOf(subject))}</a>`;
}

const KINDS = {
  page: 'Page',
  photo: 'Photo',
  question: 'Question',
  version: 'Old version of a page',
} as const satisfies Record<ReportSubject['kind'], string>;

/** "Old version of a page, from May 3, 2026, 4:10 PM". */
const kindOf = (ctx: RenderContext, { kind, versionAt }: ReportSubject) =>
  `${KINDS[kind]}${versionAt ? `, from ${formatDateTime(versionAt, ctx.config)}` : ''}`;

/** What someone wrote, and who it was. Only an admin can open the account. */
function reportText(ctx: AppContext, { text, reporter, createdAt }: Report): RawHtml {
  const name =
    reporter && ctx.moderation?.managesAccounts
      ? html`<a href="${accountPath(reporter.id)}">${reporter.name}</a>`
      : (reporter?.name ?? '');
  return html`${answerText({ text })}
<p class="recent-meta">${reporter ? html`Sent by ${name}` : 'Sent without an account'}, <time datetime="${createdAt}" data-relative>${formatDateTime(createdAt, ctx.config)}</time></p>`;
}

/** The open reports in the review queue. */
export function openReports(ctx: AppContext, groups: readonly ReportGroup[]): RawHtml {
  return html`<p>First fix what’s wrong, then close the report. If you close one by mistake, you can reopen it under “Closed reports”.</p>
<ol class="review-list">${groups.map(
    (group) => html`<li class="review-item">
<h3>${subjectHeading(ctx, group)}</h3>
<p class="recent-meta">${kindOf(ctx, group)}</p>
<p class="editor-links">${tools(group)}</p>
<ol class="answer-list">${group.reports.map((r, i) => {
      // Two reports can have the same reason and the same minute, so the number tells them apart.
      const about = html`<span class="visually-hidden"> (report ${i + 1} about ${shortText(titleOf(group))})</span>`;
      return html`<li>
<p><strong>${REASONS[r.reason]}</strong></p>
${reportText(ctx, r)}
<form class="form-actions form-actions--apart" method="post" action="${REPORTS_PATH}">
${csrfField(ctx)}
<input type="hidden" name="report" value="${r.id}">
<button class="button-primary" type="submit" name="action" value="fixed">Close as fixed${about}</button>
<button type="submit" name="action" value="dismissed">Dismiss this report${about}</button>
</form>
</li>`;
    })}</ol>
</li>`,
  )}</ol>`;
}

export interface ClosedReportsView {
  /** One page of the decisions, newest first. */
  reports: readonly ReportDecision[];
  page: number;
  hasNext: boolean;
}

const DECISIONS: Readonly<Record<ReportAction, string>> = {
  fixed: 'closed this report as fixed',
  dismissed: 'dismissed this report',
  reopen: 'reopened this report',
};

export function renderClosedReports(ctx: AppContext, view: ClosedReportsView): string {
  const title = 'Closed reports';
  const reopenForm = (r: ReportDecision, { id }: Report) => html`
<form class="form-actions" method="post" action="${REPORTS_PATH}">
${csrfField(ctx)}
<input type="hidden" name="report" value="${id}">
<button type="submit" name="action" value="reopen">Reopen this report<span class="visually-hidden"> (about ${shortText(titleOf(r))}, closed ${formatDateTime(r.at, ctx.config)})</span></button>
</form>`;
  const body = html`<p class="breadcrumb"><a href="${REVIEW_PATH}">Review queue</a></p>
<h1>${title}</h1>
<p>You can read and reopen a report for at least ${CLOSED_REPORT_DAYS} days after someone closed it. After that, its text is deleted, and only the decision stays here.</p>
${
  view.reports.length
    ? html`<ol class="recent-list">${view.reports.map(
        (r) => html`<li>${subjectHeading(ctx, r)}
<p class="recent-meta">${kindOf(ctx, r)}</p>
<p class="recent-meta">${r.actorName} ${DECISIONS[r.action]}, <time datetime="${r.at}" data-relative>${formatDateTime(r.at, ctx.config)}</time></p>
<p><strong>${REASONS[r.reason]}</strong></p>${r.report ? html`\n${reportText(ctx, r.report)}${reopenForm(r, r.report)}` : ''}</li>`,
      )}</ol>`
    : html`<p class="empty">Nobody has closed a report yet.</p>`
}
${pageLinks((page) => (page > 1 ? `${REPORTS_PATH}?page=${page}` : REPORTS_PATH), view, 'reports')}`;
  return appLayout(ctx, { title, path: REPORTS_PATH, body });
}
