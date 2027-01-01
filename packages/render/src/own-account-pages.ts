import type {
  AnswerToQuestion,
  Photo,
  Question,
  RevisionStatus,
  TrustLevel,
} from '@local-gazetteer/core';
import { ownAnswerList } from './answer-pages.js';
import type { AppContext } from './app-layout.js';
import { appLayout, csrfField, errorList, fieldState, tieProblems } from './app-layout.js';
import { formatDateTime } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import type { Moderation } from './moderation-menu.js';
import { MODERATION_PATH, MODERATION_TITLE } from './moderation-menu.js';
import type { AccountPasskeys } from './passkey-pages.js';
import { ACCOUNT_PATH, revisionPath } from './paths.js';
import { NEW_PHOTO_PATH, OWN_PHOTOS_PATH, ownPhotoList } from './photo-pages.js';
import { ownQuestionList } from './question-pages.js';
import {
  ANSWERED_QUESTIONS_PATH,
  OWN_ANSWERS_PATH,
  OWN_QUESTIONS_PATH,
} from './question-section.js';
import { PASSKEY_RULES, passkeyScripts, passkeySection } from './passkey-pages.js';
import { VERSION_HIDDEN, statusLabel } from './waiting-edits.js';

/** The pages for a person's own account (decision 0022). Moderation has its own under `/admin`. */

export const NAME_PATH = '/account/name';
export const OWN_EDITS_PATH = '/account/edits';

/** The address of the edits of the visitor that wait for review. */
const WAITING_EDITS_PATH = `${OWN_EDITS_PATH}?show=waiting`;

/** An edit in the list of its author. */
export interface OwnEdit {
  id: string;
  slug: string;
  /** The title of the page, or of the edit itself if the page is not published. */
  title: string;
  /** Null if a moderator hid the edit. */
  summary: string | null;
  status: RevisionStatus;
  /** True if it waits although the visitor sent a newer version. Nobody reviews it. */
  replaced?: boolean;
  combinedAs?: string;
  hidden?: boolean;
  createdAt: string;
}

export interface AccountView {
  displayName: string;
  email: string | null;
  role: TrustLevel;
  /** How many more edits have to be published until the next one goes live at once. */
  editsStillNeeded: number;
  /** For an account that may review, moderate or administer. Null for other accounts. */
  moderation: Moderation | null;
  /** The latest edits of the account, newest first. */
  edits: readonly OwnEdit[];
  /** True if the account has more edits than the ones in `edits`. */
  hasMoreEdits: boolean;
  /** How many of all its edits wait for review. */
  waitingEdits: number;
  /** The latest photos of the account, newest first. */
  photos: readonly Photo[];
  hasMorePhotos: boolean;
  /** The latest questions of the account, newest first. */
  questions: readonly Question[];
  hasMoreQuestions: boolean;
  /** The latest answers in plain words of the account, newest first. */
  answers: readonly AnswerToQuestion[];
  hasMoreAnswers: boolean;
  /** False if this site takes no new photos. */
  takesPhotos: boolean;
  /** Left out where passkeys cannot work, for example at the address of a development server. */
  passkeys?: AccountPasskeys;
  /** How many other browsers are signed in to the account. */
  otherBrowsers?: number;
  /** The problems of a form on this page. */
  errors?: readonly string[];
  /** The name that someone typed for a new passkey, after a problem. */
  newPasskeyName?: string;
}

export function renderAccount(ctx: AppContext, view: AccountView): string {
  const problems = tieProblems(view.errors ?? [], PASSKEY_RULES);
  const passkeys = view.passkeys
    ? passkeySection(ctx, view.passkeys, problems, view.newPasskeyName)
    : html``;
  // Each part has its own heading. The one for the whole page would only repeat the menu.
  const body = html`<h1 class="visually-hidden">Your account</h1>
${errorList(problems, passkeys)}
${view.moderation ? moderationSection(view.moderation) : ''}<section id="edits">
<h2>Your edits</h2>
${view.waitingEdits ? html`<p><a href="${WAITING_EDITS_PATH}">${view.waitingEdits === 1 ? 'One edit is waiting for review' : `${view.waitingEdits.toLocaleString('en-US')} edits are waiting for review`}</a></p>\n` : ''}${ownEditList(ctx, view.edits, 'You have no edits yet.')}
${view.hasMoreEdits ? html`<p><a href="${OWN_EDITS_PATH}">All your edits</a></p>\n` : ''}</section>
${view.questions.length ? questionSection(ctx, view) : ''}${view.answers.length ? answerSection(ctx, view) : ''}${view.takesPhotos || view.photos.length ? photoSection(ctx, view) : ''}<section>
<h2>Account and sign-in</h2>
<dl class="account-facts">
<div><dt>Display name</dt><dd class="editor-links">${view.displayName} <a href="${NAME_PATH}">Change your display name</a></dd></div>
${view.email ? html`<div><dt>Email address</dt><dd><span class="mail-to">${view.email}</span> <span class="hint">Only you and the admins of this site can see it.</span></dd></div>\n` : ''}<div><dt>Role</dt><dd>${roleInWords(view)}</dd></div>
</dl>
${passkeys}${otherBrowsers(ctx, view.otherBrowsers ?? 0)}<section id="this-browser">
<h3>This browser</h3>
<p>Signing out also deletes the unsaved drafts that this browser keeps.</p>
<form class="form" method="post" action="/logout" data-clear-drafts>
${csrfField(ctx)}
<div class="form-actions"><button type="submit">Sign out</button></div>
</form>
</section>
</section>`;
  return appLayout(ctx, {
    title: 'Your account',
    path: ACCOUNT_PATH,
    body,
    scripts: view.passkeys ? passkeyScripts(ctx) : [],
  });
}

/** Not for moderators and admins (decision 0023). */
const EXCEPTION = ', except on pages where every change needs approval.';

/** What the role means for the edits of its owner. A new account also learns how to leave it. */
function roleInWords({ role, editsStillNeeded: needed }: AccountView): string {
  switch (role) {
    case 'new':
      if (needed === 0) return `New. Your next edit goes live right away${EXCEPTION}`;
      return `New. Your edits need approval from a trusted editor. After ${needed === 1 ? 'one more approved edit' : `${needed.toLocaleString('en-US')} more approved edits`}, your edits go live right away${EXCEPTION}`;
    case 'trusted':
      return `Trusted editor. Your edits go live right away${EXCEPTION} You can review the edits of new accounts.`;
    case 'moderator':
      return 'Moderator. Your edits go live right away. You can review edits, protect pages and manage tags.';
    case 'admin':
      return 'Admin. Your edits go live right away, and you can use every part of the moderation pages.';
  }
}

/** Only for an account that asked something. A question starts on the page that it is about. */
function questionSection(ctx: AppContext, view: AccountView): RawHtml {
  return html`<section id="questions">
<h2>Your questions</h2>
${ownQuestionList(ctx, view.questions)}
${view.hasMoreQuestions ? html`<p><a href="${OWN_QUESTIONS_PATH}">All your questions</a></p>\n` : ''}</section>
`;
}

/** Only for an account that answered something in plain words. */
function answerSection(ctx: AppContext, view: AccountView): RawHtml {
  return html`<section id="answers">
<h2>Your answers</h2>
${ownAnswerList(ctx, view.answers)}
${view.hasMoreAnswers ? html`<p><a href="${OWN_ANSWERS_PATH}">All your answers</a></p>\n` : ''}</section>
`;
}

function photoSection(ctx: AppContext, view: AccountView): RawHtml {
  return html`<section id="photos">
<h2>Your photos</h2>
${view.takesPhotos ? html`<p><a href="${NEW_PHOTO_PATH}">Add a photo</a></p>\n` : ''}${ownPhotoList(ctx, view.photos)}
${view.hasMorePhotos ? html`<p><a href="${OWN_PHOTOS_PATH}">All your photos</a></p>\n` : ''}</section>
`;
}

function moderationSection(moderation: Moderation): RawHtml {
  const waiting = waitingWords(moderation);
  const answered = moderation.questionsNeedingEdit ?? 0;
  return html`<section id="moderation">
<h2><a href="${MODERATION_PATH}">${MODERATION_TITLE}</a></h2>
${waiting ? html`<p>${waiting}</p>\n` : ''}${answered ? html`<p><a href="${ANSWERED_QUESTIONS_PATH}">${answered === 1 ? 'One answered question needs an edit' : `${answered.toLocaleString('en-US')} answered questions need an edit`}</a></p>\n` : ''}</section>
`;
}

/** "2 edits, one photo and one tag are waiting for review.", or nothing if it could not be counted. */
function waitingWords(moderation: Moderation): string {
  const { waitingEdits, waitingPhotos, waitingCorrections, waitingQuestions, waitingAnswers } =
    moderation;
  const { waitingTags = 0, openReports = 0 } = moderation;
  if (
    waitingEdits === null ||
    waitingPhotos === null ||
    waitingCorrections === null ||
    waitingQuestions === null ||
    waitingAnswers === null ||
    waitingTags === null ||
    openReports === null
  )
    return '';
  const count = (n: number, one: string) =>
    n === 0 ? [] : [n === 1 ? `one ${one}` : `${n.toLocaleString('en-US')} ${one}s`];
  const waiting = [
    ...count(waitingEdits, 'edit'),
    ...count(waitingPhotos, 'photo'),
    ...count(waitingCorrections, 'photo correction'),
    ...count(waitingQuestions, 'question'),
    ...count(waitingAnswers, 'answer'),
    ...count(waitingTags, 'tag'),
    ...count(openReports, 'report'),
  ];
  if (!waiting.length) return 'Nothing is waiting for review.';
  const list = [waiting.slice(0, -1).join(', '), ...waiting.slice(-1)]
    .filter(Boolean)
    .join(' and ');
  const total =
    waitingEdits +
    waitingPhotos +
    waitingCorrections +
    waitingQuestions +
    waitingAnswers +
    waitingTags +
    openReports;
  const words = `${list} ${total === 1 ? 'is' : 'are'} waiting for review.`;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function otherBrowsers(ctx: AppContext, count: number): RawHtml {
  return html`<section id="browsers">
<h3>Other browsers</h3>
${
  count === 0
    ? html`<p>No other browsers are signed in to your account.</p>`
    : html`<p>${count === 1 ? 'One other browser is' : `${count} other browsers are`} signed in to your account.</p>
<form class="form" method="post" action="/account/sign-out-others">
${csrfField(ctx)}
<div class="form-actions"><button type="submit">Sign out all other browsers</button></div>
</form>`
}
</section>
`;
}

export interface OwnEditsView {
  /** One page of the edits, newest first. */
  edits: readonly OwnEdit[];
  /** True if the list has only the edits that wait for review. */
  onlyWaiting: boolean;
  page: number;
  hasNext: boolean;
}

/** All edits of the visitor, or the ones that wait for review. */
export function renderOwnEdits(ctx: AppContext, view: OwnEditsView): string {
  const { onlyWaiting, page } = view;
  const title = onlyWaiting ? 'Your edits waiting for review' : 'Your edits';
  const pagePath = (n: number) => {
    const query = [...(onlyWaiting ? ['show=waiting'] : []), ...(n > 1 ? [`page=${n}`] : [])];
    return `${OWN_EDITS_PATH}${query.length ? '?' : ''}${query.join('&')}`;
  };
  const empty =
    page > 1
      ? 'No more edits.'
      : onlyWaiting
        ? 'None of your edits are waiting for review.'
        : 'You have no edits yet.';
  const body = html`${breadcrumb()}
<h1>${title}${page > 1 ? `, page ${page}` : ''}</h1>
<p><a href="${onlyWaiting ? OWN_EDITS_PATH : WAITING_EDITS_PATH}">${onlyWaiting ? 'Show all your edits' : 'Show only edits waiting for review'}</a></p>
${ownEditList(ctx, view.edits, empty)}
${page === 1 && !view.hasNext ? '' : html`<p class="editor-links">${page > 1 ? html`<a href="${pagePath(page - 1)}">Newer edits</a> ` : ''}${view.hasNext ? html`<a href="${pagePath(page + 1)}">Older edits</a>` : ''}</p>`}`;
  return appLayout(ctx, { title, path: OWN_EDITS_PATH, body });
}

/** The link has a box of its own, because a direct one is a time in this list (see theme.css). */
function ownEditList(ctx: AppContext, edits: readonly OwnEdit[], empty: string): RawHtml {
  return edits.length
    ? html`<ol class="history-list">${edits.map(
        (e) => html`<li class="history-item history-item--${e.status}">
<div><a href="${revisionPath(e.slug, e.id)}">${e.title}</a></div>
${e.hidden ? html`<span class="badge badge--hidden">Hidden</span>\n<p>${VERSION_HIDDEN}</p>` : html`<span class="badge">${statusLabel(e)}</span>`}
${e.summary ? html`<p>${e.summary}</p>\n` : ''}<time class="recent-meta" datetime="${e.createdAt}" data-relative>${formatDateTime(e.createdAt, ctx.config)}</time>
</li>`,
      )}</ol>`
    : html`<p class="empty">${empty}</p>`;
}

export interface NameView {
  displayName: string;
  /** How many times a day the name can change. */
  changesPerDay: number;
  /** What the visitor typed, after a problem. */
  typedName?: string;
  errors?: readonly string[];
}

/** The form for another display name. */
export function renderNameForm(ctx: AppContext, view: NameView): string {
  const title = 'Change your display name';
  const problems = tieProblems(view.errors ?? [], { 'f-name': /^A display name / });
  const form = html`<form class="form" method="post" action="${NAME_PATH}">
${csrfField(ctx)}
<div class="field">
<label for="f-name">Display name</label>
<p class="hint" id="f-name-hint">Your name or a nickname, from 2 to 40 characters. All your edits show the new name, including earlier ones.</p>
<input id="f-name" name="display_name" required minlength="2" maxlength="40" autocomplete="off"${fieldState(problems, 'f-name', 'f-name-hint')} value="${view.typedName ?? view.displayName}">
</div>
<div class="form-actions"><button class="button-primary" type="submit">Save</button> <a href="${ACCOUNT_PATH}">Cancel</a></div>
</form>`;
  const body = html`${breadcrumb()}
<h1>${title}</h1>
<p>Your display name is <strong>${view.displayName}</strong>.</p>
${errorList(problems, form)}
${form}
<p class="hint">You can change your display name ${view.changesPerDay} times a day. The admins of this site can see your previous display names.</p>`;
  return appLayout(ctx, { title, path: NAME_PATH, body });
}

function breadcrumb(): RawHtml {
  return html`<p class="breadcrumb"><a href="${ACCOUNT_PATH}">Your account</a></p>`;
}
