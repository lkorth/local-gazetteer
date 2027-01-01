import type {
  AnswerToQuestion,
  AnsweredQuestion,
  DiffHunk,
  PageFormFields,
  PageRules,
  PageType,
  Photo,
  PhotoInText,
  Question,
  ReportGroup,
  RevisionSummary,
  SearchResult,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  KINDS_WITH,
  MAX_ADDRESS_PART_LENGTH,
  MAX_EVENT_CATEGORIES,
  MAX_OTHER_PLACE_TYPES,
  MAX_TITLE_LENGTH,
  NEW_TAB_WORDS,
  PHOTO_REMOVED,
  PAGE_TYPES,
  currentSlug,
  currentTags,
  findGroup,
  placeTypesOfGroup,
  isValidSlug,
  parseEntrySlug,
  photoIdInPath,
  photoPath,
  pluralName,
  prefixOf,
  questionPath,
  routesFor,
  sharedAddressLocality,
  tagsFromText,
  textHints,
} from '@local-gazetteer/core';
import type { AppContext, Problem } from './app-layout.js';
import {
  TAKES_FOCUS,
  appLayout,
  csrfField,
  errorList,
  fieldState,
  option,
  tieProblems,
} from './app-layout.js';
import { formatDateTime } from './context.js';
import { renderDiff } from './diff.js';
import type { EditorMerge, MergeChoices } from './editor-merge.js';
import { choiceFields, hiddenChoices, mergedNotice } from './editor-merge.js';
import { editorLabels, editorProblems, problemTexts } from './editor-problems.js';
import type { HtmlValue, RawHtml } from './html.js';
import { html, raw } from './html.js';
import { icon } from './icons.js';
import { ADD_PAGE_PATH, ADD_PAGE_TITLE, privacyHint, writingGuide } from './layout.js';
import type { MissingLink, PreviewLinkWarning } from './link-notices.js';
import { linkNotices } from './link-notices.js';
import { licenseLink } from './links.js';
import { basemapAttribute, localityView, mapCredit } from './map-section.js';
import { mainPhoto } from './main-photo.js';
import { REPORTS_PATH, REVIEW_PATH, hideVersionPath } from './moderation-menu.js';
import { PAGE_TYPE_LABELS } from './page-types.js';
import { editPath, historyPath, leadSummary } from './pages.js';
import { revisionPath } from './paths.js';
import { passkeyScripts, passkeySignInForm } from './passkey-pages.js';
import { NEW_PHOTO_PATH, thumbnail, waitingPhotos } from './photo-pages.js';
import { protectedPath } from './protection-pages.js';
import type { EditorQuestions } from './question-fields.js';
import { questionFields } from './question-fields.js';
import { waitingAnswers } from './answer-pages.js';
import type { CorrectionToReview } from './photo-correction-pages.js';
import { waitingCorrections } from './photo-correction-pages.js';
import { waitingQuestions } from './question-pages.js';
import { reportLink } from './report-link.js';
import { openReports } from './report-pages.js';
import { resultList } from './search.js';
import type { EditorWaiting } from './waiting-edits.js';
import {
  VERSION_HIDDEN,
  combinedNote,
  sentAt,
  statusLabel,
  waitingNotices,
} from './waiting-edits.js';
import { hiddenNote } from './hidden-version-pages.js';

/**
 * Templates for the dynamic pages: sign-in, the editor, history and review. The server
 * renders them per request, for one visitor, and never caches them. They share the layout
 * of the reading pages, ask search engines to skip them, and may load the editor script.
 */

/** For a text that the site can't take anymore: what happened, and the text, so nobody loses it. */
export function renderLostText(
  ctx: AppContext,
  input: { title: string; path: string; paragraphs: readonly HtmlValue[]; text: string },
): string {
  const body = html`<h1>${input.title}</h1>
${input.paragraphs.map((p) => html`<p>${p}</p>\n`)}${
    input.text
      ? html`<div class="form"><div class="field">
<label for="lost-text">Your text</label>
<p class="hint" id="lost-text-hint">Copy it if you want to keep it.</p>
<textarea id="lost-text" rows="6" readonly aria-describedby="lost-text-hint">
${input.text}</textarea>
</div></div>
`
      : ''
  }`;
  return appLayout(ctx, { title: input.title, path: input.path, body });
}

/** A short page with a heading and a few paragraphs, for results and errors. */
export function renderMessage(
  ctx: AppContext,
  input: {
    title: string;
    path: string;
    paragraphs: readonly HtmlValue[];
    /** The slug of a page whose browser draft the editor script deletes: it was submitted. */
    clearDraft?: string;
  },
): string {
  const body = html`<h1>${input.title}</h1>
${input.paragraphs.map((p) => html`<p>${p}</p>\n`)}${input.clearDraft ? html`<div data-clear-draft="${input.clearDraft}" hidden></div>\n` : ''}`;
  return appLayout(ctx, { title: input.title, path: input.path, body });
}

export interface SendAgainView {
  path: string;
  /** What went wrong, and what became of the change. */
  reason: string;
  /** The fields of the form that the browser sent. Empty if the server could not read them. */
  sent: readonly (readonly [name: string, value: string])[];
}

/**
 * A page for a form that failed on the server. It keeps what the form sent, because a browser
 * does not always bring back the text when someone goes back. Use it only for a form that does
 * nothing the second time if the first time worked after all.
 */
export function renderSendAgain(ctx: AppContext, { path, reason, sent }: SendAgainView): string {
  const title = 'Your form didn’t go through';
  const body = html`<h1>${title}</h1>
<p>${reason}</p>
${
  sent.length
    ? html`<p>This page keeps what you sent. Leave it open, wait a minute, then send it again.</p>
<form class="form" method="post" action="${path}">
${sent.map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}">\n`)}<div class="form-actions"><button class="button-primary" type="submit">Send the form again</button></div>
</form>`
    : html`<p>Go back to the form, wait a minute, then send it again.</p>`
}`;
  return appLayout(ctx, { title, path, body });
}

// Sign-in

export interface SignInView {
  next: string;
  email?: string;
  errors?: readonly string[];
  /** True where passkeys can work. The script still hides them in a browser without them. */
  passkeys?: boolean;
  /** False for someone outside the limit on editing, who can't make an account (decision 0028). */
  newAccounts?: boolean;
}

/** The sign-in page, which then leads to `next`. */
export function signInPath(next: string): string {
  return `/login?next=${encodeURIComponent(next)}`;
}

export function renderSignIn(ctx: AppContext, view: SignInView): string {
  const problems = tieProblems(view.errors ?? [], {
    'f-email': /^(Enter a full email address|There’s no account)/,
  });
  const form = html`<form class="form" method="post" action="/login">
<input type="hidden" name="next" value="${view.next}">
<label for="f-email">Email address</label>
<p class="hint" id="f-email-hint">We’ll send you a link that signs you in.${view.newAccounts === false ? '' : ' If you’re new, the link also creates your account.'}</p>
<input id="f-email" name="email" type="email" autocomplete="email" data-1p-ignore required maxlength="254"${fieldState(problems, 'f-email', 'f-email-hint')} value="${view.email ?? ''}">
${privacyHint(ctx.config)}<div class="form-actions"><button class="button-primary" type="submit">Send me a sign-in link</button></div>
</form>`;
  const body = html`<h1>Sign in</h1>
${errorList(problems, form)}
${form}${view.passkeys ? html`\n${passkeySignInForm(view.next)}` : ''}`;
  return appLayout(ctx, {
    title: 'Sign in',
    path: '/login',
    body,
    scripts: view.passkeys ? passkeyScripts(ctx) : [],
  });
}

export function renderSignInSent(
  ctx: AppContext,
  view: { email: string; next: string; devMailbox: boolean },
): string {
  return renderMessage(ctx, {
    title: 'Check your email',
    path: '/login',
    paragraphs: [
      html`We sent a sign-in link to <strong>${view.email}</strong>. The link works once, for 15 minutes.`,
      html`If no email arrives in a few minutes, look in your spam folder or <a href="${signInPath(view.next)}">ask for a new link</a>.`,
      ...(view.devMailbox
        ? [
            html`This is a development server. Open the <a href="/login/dev-mailbox">development mailbox</a> to read the email.`,
          ]
        : []),
    ],
  });
}

export interface VerifyView {
  token: string;
  next: string;
  /** The address the link was sent to, so a forwarded link does not sign in by surprise. */
  email: string;
  /** True for an address with no account yet: the form also asks for a display name. */
  newAccount: boolean;
  displayName?: string;
  errors?: readonly string[];
  /** True where passkeys can work. The script then tells the server if the browser knows them. */
  passkeys?: boolean;
}

/**
 * The page a sign-in link opens. Signing in takes a button press, because mail scanners
 * open links in email, and a scanner must not use up the link.
 */
export function renderVerify(ctx: AppContext, view: VerifyView): string {
  const problems = tieProblems(
    view.errors ?? [],
    view.newAccount ? { 'f-name': /^A display name / } : {},
  );
  const license = licenseLink(ctx);
  const form = html`<form class="form" method="post" action="/login/verify">
<input type="hidden" name="token" value="${view.token}">
<input type="hidden" name="next" value="${view.next}">
${view.passkeys ? html`<input type="hidden" name="passkeys" data-passkey-support>\n` : ''}${
    view.newAccount
      ? html`<label for="f-name">Display name</label>
<p class="hint" id="f-name-hint">Shown with your edits. Use your name or a nickname, from 2 to 40 characters.</p>
<input id="f-name" name="display_name" required minlength="2" maxlength="40"${fieldState(problems, 'f-name', 'f-name-hint')} value="${view.displayName ?? ''}">
${license ? html`<p class="hint">Text you publish is released under ${license}.</p>\n` : ''}${privacyHint(ctx.config)}`
      : ''
  }<div class="form-actions"><button class="button-primary" type="submit">${view.newAccount ? 'Create account' : 'Sign in'}</button></div>
</form>`;
  const body = html`<h1>${view.newAccount ? 'Create your account' : 'Sign in'}</h1>
<p>${view.newAccount ? 'New account for' : 'Signing in as'} <strong>${view.email}</strong>.</p>
${errorList(problems, form)}
${form}`;
  return appLayout(ctx, {
    title: 'Sign in',
    path: '/login/verify',
    body,
    scripts: view.passkeys ? passkeyScripts(ctx) : [],
  });
}

export interface DevMessage {
  to: string;
  subject: string;
  text: string;
  sentAt: string;
}

/** Development only: the email the server would have sent. Links in the text are clickable. */
export function renderDevMailbox(ctx: AppContext, messages: readonly DevMessage[]): string {
  const body = html`<h1>Development mailbox</h1>
<p>This server sends no real email. Each message it would have sent is here, newest first.</p>
${
  messages.length
    ? html`<ol class="mailbox">${messages.map(
        (
          m,
        ) => html`<li><p><strong>${m.subject}</strong> to <span class="mail-to">${m.to}</span>, ${formatDateTime(m.sentAt, ctx.config)}</p>
<pre>${linkify(m.text)}</pre></li>`,
      )}</ol>`
    : html`<p class="empty">No messages yet.</p>`
}`;
  return appLayout(ctx, { title: 'Development mailbox', path: '/login/dev-mailbox', body });
}

function linkify(text: string): RawHtml {
  const parts: HtmlValue[] = [];
  let last = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"]+/g)) {
    parts.push(text.slice(last, match.index));
    // On a phone, a long address breaks after a slash and not inside a word.
    const pieces = match[0].split(/(?<=[^/]\/)(?=[^/])/);
    parts.push(
      html`<a href="${match[0]}">${pieces.map((piece, i) => html`${i ? html`<wbr>` : ''}${piece}`)}</a>`,
    );
    last = match.index + match[0].length;
  }
  parts.push(text.slice(last));
  return html`${parts}`;
}

// Adding a page

/** What the site has already that the new page may repeat. */
export type FoundPages =
  | { kind: 'exists'; page: { slug: string; title: string } }
  /** Someone wrote a page at this address, and it waits for review. */
  | { kind: 'waiting'; slug: string; isOwn: boolean }
  | { kind: 'similar'; slug: string; results: readonly SearchResult[]; vocabulary: Vocabulary };

export interface AddPageView {
  /** As the visitor typed it. */
  title: string;
  errors?: readonly string[];
  found?: FoundPages;
}

/**
 * The page that starts a new page. Its form asks only for the title. It changes nothing, so it
 * uses GET, and the title stays in the address through a sign-in, a failure and a reload.
 */
export function renderAddPage(ctx: AppContext, { title, errors, found }: AddPageView): string {
  const problems = tieProblems(errors ?? [], { 'f-title': /^Type a title|^This title / });
  const form = html`<form class="form" method="get" action="${ADD_PAGE_PATH}">
<label for="f-title">Title</label>
<p class="hint" id="f-title-hint">The name that people here use. The page’s web address comes from this title and can’t change later. The title can.</p>
<input id="f-title" name="title" required maxlength="${MAX_TITLE_LENGTH}" autocomplete="off"${fieldState(problems, 'f-title', 'f-title-hint')} value="${title}">
<div class="form-actions"><button class="${found ? 'button-secondary' : 'button-primary'}" type="submit">Continue</button></div>
</form>`;
  const body = html`<h1>${ADD_PAGE_TITLE}</h1>
${errorList(problems, form)}${found ? foundPages(ctx, title, found) : ''}
${form}`;
  return appLayout(ctx, { title: ADD_PAGE_TITLE, path: ADD_PAGE_PATH, body });
}

/** What to do about a page that the site has already. It comes before the form. */
function foundPages(ctx: AppContext, title: string, found: FoundPages): RawHtml {
  if (found.kind === 'similar')
    return html`<section aria-labelledby="found-heading">
<h2 id="found-heading" tabindex="-1" autofocus>Is it one of these?</h2>
<p>These pages have similar titles. If one is what you meant to write about, open it and add to it.</p>
${resultList(ctx, found.results, found.vocabulary)}
<p><a class="button button-primary" href="${editPath(found.slug, title)}">No, create a page called ${title}</a></p>
</section>`;
  if (found.kind === 'waiting' && found.isOwn)
    return html`<div class="notice"${TAKES_FOCUS}>
<p class="notice-title">You’ve already written this page</p>
<p>It’s waiting for review, and readers will see it once it’s approved. If your page is about something else, change the title below, for example by adding a street.</p>
<p><a href="${editPath(found.slug)}">Keep working on your page</a></p>
</div>`;
  if (found.kind === 'waiting')
    return html`<div class="notice"${TAKES_FOCUS}>
<p class="notice-title">Someone has already written this page</p>
<p>It’s waiting for review, and readers will see it once it’s approved. The <a href="${historyPath(found.slug)}">history</a> shows its text. If your page is about something else, change the title below, for example by adding a street.</p>
<p>If you write a new version, a reviewer can approve only one of the two. <a href="${editPath(found.slug, title)}">Write a new version anyway</a></p>
</div>`;
  const { page } = found;
  return html`<div class="notice"${TAKES_FOCUS}>
<p class="notice-title">The page “${page.title}” already exists</p>
<p>You can add to it. If your page is about something else, change the title below, for example by adding a street.</p>
<p class="editor-links"><a href="${routesFor(ctx.config).pagePath(page.slug)}">View the page</a> <a href="${editPath(page.slug)}">Edit the page</a></p>
</div>`;
}

// The editor

export interface EditorView {
  slug: string;
  /** The path readers use for the page. */
  pagePath: string;
  /** The page's current title, or null for a new page. */
  currentTitle: string | null;
  /**
   * For a description page: the name of the vocabulary entry it describes. Its title and type are
   * fixed.
   */
  entryName?: string;
  fields: PageFormFields;
  /**
   * The fields of the published page as it is now, for the note about what another kind of page
   * removes. Left out for a new page, and if the page could not be read: the form then has no note.
   */
  stored?: PageFormFields;
  /** The place types, event categories and areas the form offers. */
  vocabulary: Vocabulary;
  /** True if every edit of the page waits for a moderator and the author is none. */
  needsModerator?: boolean;
  /** True if the site takes photos. */
  takesPhotos?: boolean;
  /** The photos in the text and the main photo, as the author sees them. */
  photos?: readonly PhotoChoice[];
  /** The open questions about the page, which the edit can answer. */
  questions?: EditorQuestions;
  /** The revision the edit starts from, or null for a new page. */
  baseRevisionId: string | null;
  /** The visitor's own edit that waits, if the text of the form started from it. */
  waitingRevisionId?: string | null;
  /** The edits of the page that wait for review. */
  waiting?: EditorWaiting;
  editSummary: string;
  errors: readonly string[];
  /** Changes of someone else that the site can't put into the text of the form. */
  conflict?: EditorConflict;
  /** Changes of someone else that are in the text of the form, or that the visitor decides about. */
  merge?: EditorMerge;
  /** What the visitor chose so far, by the id of the conflict. */
  choices?: MergeChoices;
  preview?: Preview;
  /**
   * True when the form holds text the author sent, not the published page: after a
   * preview or a problem. The draft script then keeps it as unsaved.
   */
  unsaved?: boolean;
}

/** Changes that are missing in the text of the form. */
export interface EditorConflict {
  /** Null if a moderator hid the version that the form starts from, because its lines would show. */
  hunks: readonly DiffHunk[] | null;
  /**
   * Where they are. In an edit that someone else published during this one, unless it says
   * otherwise: `since-sent` is for one that was published after the visitor sent the edit that the
   * form starts from, and an edit is another version that the visitor sent.
   */
  source?: 'since-sent' | RevisionSummary;
}

/** A photo that the form offers as the main photo. */
export interface PhotoChoice {
  id: string;
  /** From `photoInText`. Undefined if there is nothing that this author may know. */
  found: PhotoInText | undefined;
}

/** What `renderMarkdown` made of the text in the form, and what the page names in vain. */
export interface Preview {
  mainPhoto?: PhotoInText | undefined;
  html: string;
  hasText: boolean;
  /** Pages that don't exist. */
  missingLinks: readonly MissingLink[];
  /** Its other links that lead nowhere on this site. */
  linkWarnings: readonly PreviewLinkWarning[];
  /** Addresses of photos that show nothing. */
  missingPhotos: readonly string[];
}

/**
 * Marks a field that only some kinds of page have. `theme.css` hides it while another kind is
 * chosen, without a script (decision 0020). A browser that cannot do that shows every field.
 */
const onlyFor = (key: keyof typeof KINDS_WITH): RawHtml =>
  html` data-kinds="${KINDS_WITH[key].join(' ')}"`;

/** Says what a field is for, in a browser that cannot hide it. */
const kindHint = (text: string): RawHtml => html`<span class="kind-hint">${text} </span>`;

/** The kinds that the menu offers for an ordinary page. */
const OFFERED_KINDS = PAGE_TYPES.filter((type) => type !== 'description');

/**
 * What the published page loses if it is published as another kind: a note below the menu for each
 * set of kinds that has fields of its own. It shows only while such a kind is chosen, but its words
 * are always true, because a screen reader reads them with the menu.
 */
function kindNotes({ config }: AppContext, { stored, entryName }: EditorView) {
  if (!stored || entryName) return [];
  const labels = editorLabels(config);
  const fields: Record<keyof typeof KINDS_WITH, [label: string, ...values: string[]][]> = {
    place_type: [[labels.placeType, stored.placeType]],
    other_place_types: [[labels.otherPlaceTypes, ...stored.otherPlaceTypes]],
    former: [[`“${stored.type === 'event-series' ? labels.ended : labels.former}”`, stored.former]],
    address: [
      [labels.street, stored.addressStreet],
      [labels.addressLocality, stored.addressLocality],
      [labels.postalCode, stored.addressPostalCode],
    ],
    event_categories: [[labels.eventCategories, ...stored.eventCategories]],
  };
  const sets = new Map<string, { kinds: readonly PageType[]; names: string[] }>();
  for (const key of Object.keys(KINDS_WITH) as (keyof typeof KINDS_WITH)[]) {
    const kinds = KINDS_WITH[key];
    const filled = fields[key].filter(([, ...values]) => values.some((value) => value.trim()));
    if (!filled.length) continue;
    const set = sets.get(kinds.join(' ')) ?? { kinds, names: [] };
    set.names.push(...filled.map(([label]) => label));
    sets.set(kinds.join(' '), set);
  }
  return [...sets.values()].map(({ kinds, names }, i) => {
    const others = OFFERED_KINDS.filter((type) => !kinds.includes(type));
    const id = `f-type-note-${i + 1}`;
    const keeps = kinds.map((type) => `“${PAGE_TYPE_LABELS[type]}”`).join(' and ');
    return {
      id,
      note: html`<p class="hint kind-note" id="${id}" data-kinds="${others.join(' ')}">Only ${keeps} pages have these fields, so publishing this page as another kind removes them: ${names.join(', ')}. The history keeps the old version.</p>\n`,
    };
  });
}

export function renderEditor(ctx: AppContext, view: EditorView): string {
  const { config } = ctx;
  const { fields } = view;
  const labels = editorLabels(config);
  const problems = editorProblems(config, view.errors, fields);
  // A new page has the title that the author chose, or none while that field is empty.
  const newTitle = (view.entryName ?? fields.title).trim();
  const heading =
    view.currentTitle !== null
      ? html`Edit “${view.currentTitle}”`
      : newTitle
        ? html`Create “${newTitle}”`
        : 'Create a page';
  const types = view.entryName ? (['description'] as const) : OFFERED_KINDS;
  const notes = kindNotes(ctx, view);
  const areas = view.vocabulary.areas;
  const about = html`<fieldset class="editor-fields">
<legend>About this page</legend>
<div class="field">
<label for="f-title">${labels.title}</label>
${
  view.entryName
    ? html`<p class="hint" id="f-title-hint">This page describes ${view.entryName}, so its title is that name. Only ${parseEntrySlug(view.slug)?.prefix === 'tags' ? 'a moderator' : 'an admin'} can change it.</p>
<input id="f-title" name="title" readonly value="${view.entryName}"${fieldState(problems, 'f-title', 'f-title-hint')}>`
    : html`<input id="f-title" name="title" required maxlength="200"${fieldState(problems, 'f-title')} value="${fields.title}">`
}
</div>
<div class="field">
<label for="f-type">${labels.type}</label>
<select id="f-type" name="type"${fieldState(problems, 'f-type', notes.map(({ id }) => id).join(' '))}>${types.map((t) => option(t, PAGE_TYPE_LABELS[t], view.entryName ? 'description' : fields.type || 'place'))}</select>
${notes.map(({ note }) => note)}</div>
${
  view.entryName
    ? ''
    : html`<div class="field"${onlyFor('place_type')}>
<label for="f-place-type">${labels.placeType}</label>
<p class="hint" id="f-place-type-hint">${kindHint('Only for places.')}Choose the one that fits best.</p>
<select id="f-place-type" name="place_type"${fieldState(problems, 'f-place-type', 'f-place-type-hint')}>${placeTypeOptions(view.vocabulary, fields.placeType)}</select>
</div>
${otherPlaceTypes(ctx, view, problems)}
${formerField(ctx, view, problems)}
${eventCategories(ctx, view, problems)}${
        areas.length || fields.area.trim()
          ? html`<div class="field">
<label for="f-area">${labels.area}</label>
<select id="f-area" name="area"${fieldState(problems, 'f-area')}>${areaOptions(view.vocabulary, fields.area)}</select>
</div>\n`
          : ''
      }`
}
${tagsField(ctx, view, problems)}<div class="field">
<label for="f-summary">${labels.summary}</label>
<p class="hint" id="f-summary-hint">One sentence for lists, search results and the map. The page itself shows it only while it has no text.</p>
<textarea id="f-summary" name="summary" rows="3" maxlength="300"${fieldState(problems, 'f-summary', 'f-summary-hint')}>
${fields.summary}</textarea>
</div>
</fieldset>
${whereFields(ctx, view, problems)}`;
  // A new tab, because the form can hold text that nobody saved, and without a script nothing warns.
  // The line stands before the label, so that the label, the hint and the field stay together.
  const guide = writingGuide(config);
  const license = licenseLink(ctx);
  const text = html`${guide ? html`<p class="hint">How to write for this site: <a href="${guide.path}" target="_blank">${guide.label} ${NEW_TAB_WORDS}</a></p>\n` : ''}<div class="field">
<label for="f-body">${labels.body}</label>
<p class="hint" id="f-body-hint">Write in Markdown. Link to another page with <code>[[Page title]]</code>, or <code>[[Page title|other words]]</code>. Link to ${config.labels.areas.toLowerCase()}, place types, event categories or tags with their paths, for example <code>[[types/park]]</code>. Add a reference with <code>[^1]</code> and, at the end, <code>[^1]: Where the fact comes from.</code></p>
<textarea id="f-body" name="body" rows="20"${fieldState(problems, 'f-body', 'f-body-hint')}>
${fields.body}</textarea>
${view.takesPhotos ? addPhoto() : ''}</div>
${mainPhotoChoice(ctx, view, problems)}`;
  const { merge, choices = {} } = view;
  const isOpen = merge !== undefined && merge.conflicts.length > 0;
  const takesFocus = problems.length === 0;
  // A new page needs a title first. On a page that exists, most edits change the text.
  const form = html`<form class="editor" method="post" action="${editPath(view.slug)}" data-draft="${view.slug}" data-area-label="${labels.area}" data-place-kinds="${KINDS_WITH.other_place_types.join(' ')}" data-event-kinds="${KINDS_WITH.event_categories.join(' ')}" data-base="${view.baseRevisionId ?? 'new'}" data-waiting="${view.waitingRevisionId ?? ''}"${ctx.assets.visualScript ? html` data-visual="${ctx.assets.visualScript}"` : ''}${view.unsaved ? raw(' data-unsaved') : ''}${merge && !isOpen ? raw(' data-merged') : ''}>
${csrfField(ctx)}
<input type="hidden" name="base_revision_id" value="${view.baseRevisionId ?? ''}">
<input type="hidden" name="waiting_revision_id" value="${view.waitingRevisionId ?? ''}">
<div class="editor-connection notice" role="status" hidden></div>
<div class="editor-draft notice" role="status" hidden></div>
${isOpen && merge ? choiceFields(ctx, merge, choices, { vocabulary: view.vocabulary, photos: view.photos?.map(({ id, found }) => ({ id, words: choiceWords(id, found) })) ?? [] }, takesFocus) : hiddenChoices(choices)}${view.questions ? questionFields(ctx, view.questions) : ''}${
    view.currentTitle === null
      ? html`${about}
${text}`
      : html`${text}
${about}`
  }
<div class="field">
<label for="f-edit-summary">${labels.editSummary}</label>
<input id="f-edit-summary" name="edit_summary" maxlength="200"${fieldState(problems, 'f-edit-summary')} value="${view.editSummary}">
</div>
${license ? html`<p class="hint editor-license">By publishing, you agree to release your text under ${license}. Anyone can change it.</p>\n` : ''}<div class="form-actions">
<button class="button-secondary" type="submit" name="action" value="preview">Preview</button>
<button class="button-primary" type="submit" name="action" value="publish">Publish</button>
<a href="${view.currentTitle === null ? '/' : view.pagePath}">Cancel</a>
</div>
</form>`;
  const body = html`<h1>${heading}</h1>
${view.currentTitle === null ? '' : html`<p class="editor-links"><a href="${view.pagePath}">View the page</a> <a href="${historyPath(view.slug)}">History</a></p>\n`}${view.needsModerator ? html`<div class="notice"><p>Every change to this page needs approval. Readers see your edit after a moderator or an admin approves it.</p></div>\n` : ''}${view.waiting ? waitingNotices(ctx, view.waiting) : ''}${errorList(problems, form)}
${view.conflict ? conflictNotice(ctx, view.slug, view.conflict, takesFocus) : ''}${merge && !isOpen ? mergedNotice(ctx, merge, fields, takesFocus) : ''}
${view.preview ? previewSection(view.preview, fields.summary.trim(), fields.body) : ''}
${form}`;
  return appLayout(ctx, {
    title:
      view.currentTitle === null ? `Create ${newTitle || 'a page'}` : `Edit ${view.currentTitle}`,
    path: editPath(view.slug),
    body,
    bodyClass: 'editing',
    showAreas: areas.length > 0,
    scripts: hasPicker(ctx) && ctx.assets.mapScript ? [ctx.assets.mapScript] : [],
  });
}

/**
 * Leads to the form for a new photo, in a new tab for the same reason as the guide. The script of
 * the editor puts a button in its place, which opens the form here.
 */
function addPhoto(): RawHtml {
  return html`<div class="editor-photo" data-add-photo>
<a class="button button-secondary" href="${NEW_PHOTO_PATH}" target="_blank" aria-describedby="add-photo-hint">Add a photo ${NEW_TAB_WORDS}</a>
<p class="hint" id="add-photo-hint">Upload the photo there, then paste the line you get into this text.</p>
</div>
`;
}

/**
 * The choice of the main photo, which works without the script. The photos in the text are there to
 * choose, and the field takes any other one. What someone pastes wins over the choice above it, and
 * both come back as they were sent.
 */
function mainPhotoChoice(
  { config }: AppContext,
  { fields, photos = [], takesPhotos }: EditorView,
  problems: readonly Problem[],
): RawHtml | '' {
  const pasted = fields.pastedMainPhoto;
  const chosen = photoIdInPath(fields.mainPhoto.trim());
  const offered = photos.filter(({ id, found }) => id === chosen || found?.kind === 'photo');
  if (chosen !== null && !offered.some(({ id }) => id === chosen))
    offered.unshift({ id: chosen, found: undefined });
  if (!takesPhotos && !offered.length && !pasted.trim()) return '';
  const choice = (value: string, isChosen: boolean, words: HtmlValue) =>
    html`<label class="check"><input type="radio" name="main_photo" value="${value}"${isChosen ? html` checked` : ''}> ${words}</label>\n`;
  return html`<fieldset class="main-photo-choice">
<legend>${editorLabels(config).mainPhoto}</legend>
<p class="hint">Readers see it at the top of the page, and in the preview when someone shares a link.</p>
${choice('', chosen === null, html`<span>No main photo</span>`)}${offered.map(({ id, found }) => choice(photoPath(id), id === chosen, choiceWords(id, found)))}${
    takesPhotos
      ? html`<div class="editor-photo" data-add-main-photo>
<a class="button button-secondary" href="${NEW_PHOTO_PATH}" target="_blank">Add a main photo ${NEW_TAB_WORDS}</a>
</div>
`
      : ''
  }<div class="field">
<label for="f-main-photo">Another photo</label>
<p class="hint" id="f-main-photo-hint">To use a photo that’s already on this site, paste its line or web address. The page then uses it instead of your choice above.</p>
<input id="f-main-photo" name="main_photo_address" autocomplete="off"${fieldState(problems, 'f-main-photo', 'f-main-photo-hint')} value="${pasted}">
</div>
</fieldset>`;
}

/** The picture and the description, or why there are none. */
function choiceWords(id: string, found: PhotoInText | undefined): RawHtml {
  if (!found) return html`<span>The photo at <code>${photoPath(id)}</code></span>`;
  if (found.kind === 'removed') return html`<span>${PHOTO_REMOVED}</span>`;
  if (found.kind === 'note') return html`<span>${found.note.text}</span>`;
  const { photo, file, note } = found;
  return html`${thumbnail(photo, file)} <span>${photo.description}${note ? html` <span class="photo-note">${note.text}</span>` : ''}</span>`;
}

/** The address and the point on the map. A description page has only the point. */
function whereFields(ctx: AppContext, view: EditorView, problems: readonly Problem[]): RawHtml {
  const { fields } = view;
  const labels = editorLabels(ctx.config);
  return html`<fieldset class="editor-fields">
<legend>Where it is</legend>
${view.entryName ? '' : addressFields(ctx, view, problems)}${hasPicker(ctx) ? picker(ctx) : ''}<div class="field field--pair">
<div><label for="f-lat">${labels.lat}</label>
<input id="f-lat" name="lat" inputmode="decimal" autocomplete="off"${fieldState(problems, 'f-lat')} value="${fields.lat}"></div>
<div><label for="f-lng">${labels.lng}</label>
<input id="f-lng" name="lng" inputmode="decimal" autocomplete="off"${fieldState(problems, 'f-lng')} value="${fields.lng}"></div>
</div>
</fieldset>`;
}

/** Without autofill: a browser would offer the author's own address. */
function addressFields(
  { config }: AppContext,
  { fields }: EditorView,
  problems: readonly Problem[],
): RawHtml {
  const labels = editorLabels(config);
  const input = (id: string, name: string, value: string) =>
    html`<input id="${id}" name="${name}" autocomplete="off" maxlength="${MAX_ADDRESS_PART_LENGTH}"${fieldState(problems, id, `${id}-hint`)} value="${value}">`;
  const locality = sharedAddressLocality(config);
  const postalCode = config.address?.postalCode;
  return html`<div class="field field--wide"${onlyFor('address')}>
<label for="f-address-street">${labels.street}</label>
<p class="hint" id="f-address-street-hint">${kindHint('Only for places.')}The number and the street. Leave it out if the place has none, like a statue or a trail.</p>
${input('f-address-street', 'address_street', fields.addressStreet)}
</div>
<div class="field"${onlyFor('address')}>
<label for="f-address-locality">${labels.addressLocality}</label>
<p class="hint" id="f-address-locality-hint">Only if the address isn’t in ${locality}.</p>
${input('f-address-locality', 'address_locality', fields.addressLocality)}
</div>
<div class="field"${onlyFor('address')}>
<label for="f-address-postal-code">${labels.postalCode}</label>
<p class="hint" id="f-address-postal-code-hint">${postalCode ? `Only if it isn’t ${postalCode}, or if the address isn’t in ${locality}.` : 'If you know it.'}</p>
${input('f-address-postal-code', 'address_postal_code', fields.addressPostalCode)}
</div>
`;
}

/** Without streets there is nothing to find a place by, so the author types the numbers. */
function hasPicker({ config, assets }: AppContext): boolean {
  return config.map.basemap !== undefined && assets.mapScript !== undefined;
}

/**
 * The map that sets the latitude and the longitude. The map script fills it and adds the
 * buttons. Without the script it does not show, and the two fields below it do the same.
 */
function picker(ctx: AppContext): RawHtml {
  return html`<div class="map-picker field field--wide" data-map-optional>
<p class="hint" id="map-picker-hint">Tap or click the map to place the marker. Drag the marker to move it. The map fills in the latitude and longitude.</p>
<div class="map" role="group" aria-label="Choose the location" aria-describedby="map-picker-hint" data-map data-picker${localityView(ctx)}${basemapAttribute(ctx)}></div>${mapCredit(ctx)}
</div>
`;
}

/**
 * The label of a value that the form offers no option for, such as a retired type, or null.
 * It stays selected, so saving the form never drops it without a word.
 */
function notInUse(
  vocabulary: Vocabulary,
  kind: 'area' | 'place-type' | 'event-category',
  selected: string,
): string | null {
  const offered = {
    area: vocabulary.areas,
    'place-type': vocabulary.placeTypes.filter((t) => findGroup(vocabulary, t.group)),
    'event-category': vocabulary.eventCategories,
  }[kind];
  if (selected.trim() === '' || offered.some((e) => e.slug === selected)) return null;
  const retired = vocabulary.retired?.find((e) => e.kind === kind && e.slug === selected);
  const currentEntry = currentSlug(vocabulary, prefixOf(kind), selected);
  const current = offered.find((e) => e.slug === currentEntry);
  return `${retired?.name ?? selected} (not in use${current ? `, shown as ${current.name}` : ''})`;
}

function areaOptions(vocabulary: Vocabulary, selected: string): RawHtml {
  const kept = notInUse(vocabulary, 'area', selected);
  return html`${option('', 'None', selected)}${kept ? option(selected, kept, selected) : ''}${vocabulary.areas.map((a) => option(a.slug, a.name, selected))}`;
}

/** Not for the description page of a tag: the page is about that tag already. */
function tagsField(
  { config }: AppContext,
  view: EditorView,
  problems: readonly Problem[],
): RawHtml | '' {
  if (parseEntrySlug(view.slug)?.prefix === 'tags') return '';
  return html`<div class="field">
<label for="f-tags">${editorLabels(config).tags}</label>
<p class="hint" id="f-tags-hint">Separate tags with commas. Use lowercase letters, digits and hyphens, for example <code>school-lore</code>. Readers see a new tag after a moderator approves it.</p>
<input id="f-tags" name="tags" autocomplete="off"${fieldState(problems, 'f-tags', 'f-tags-hint')} value="${view.fields.tags}">
${tagNotes(view)}</div>
`;
}

/** What readers see of the tags that are not approved as they are. */
function tagNotes({ fields, vocabulary }: EditorView): RawHtml | '' {
  const notes = [...new Set(tagsFromText(fields.tags))].flatMap((slug) => {
    // The form reports a word that cannot be a tag as an error.
    if (!isValidSlug(slug) || vocabulary.tags.some((t) => t.slug === slug)) return [];
    const current = currentTags(vocabulary, [slug])[0];
    if (current) return [html`<code>${slug}</code> shows as “${current.name}”.`];
    const dropped =
      vocabulary.unapprovedTags?.some((t) => t.slug === slug && t.status === 'rejected') ||
      vocabulary.retired?.some((e) => e.kind === 'tag' && e.slug === slug);
    return [
      dropped
        ? html`<code>${slug}</code> isn’t in use on this site, so readers don’t see it.`
        : html`<code>${slug}</code> is new. Readers will see it once a moderator approves it.`,
    ];
  });
  return notes.length
    ? html`<ul class="hint tag-notes">${notes.map((n) => html`<li>${n}</li>`)}</ul>
`
    : '';
}

/** Menus for more place types. There is always one for each value that the page has. */
function otherPlaceTypes(
  { config }: AppContext,
  { fields, vocabulary }: EditorView,
  problems: readonly Problem[],
): RawHtml {
  const label = editorLabels(config).otherPlaceTypes;
  const chosen = fields.otherPlaceTypes;
  const count = Math.max(MAX_OTHER_PLACE_TYPES, chosen.length);
  const state = fieldState(problems, 'f-other-place-type-1', 'f-other-place-types-hint');
  const menus = Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return html`<select id="f-other-place-type-${n}" name="other_place_type_${n}" aria-label="${label}, choice ${n}"${state}>${placeTypeOptions(vocabulary, chosen[i] ?? '')}</select>`;
  });
  return html`<div class="field field--choices"${onlyFor('other_place_types')}>
<label for="f-other-place-type-1">${label}</label>
<p class="hint" id="f-other-place-types-hint">${kindHint('Only for places.')}Other place types that fit too, for example a restaurant that is also a bar.</p>
${menus}
</div>`;
}

/**
 * The checkbox for a place that has closed or is gone, or for an event series that has ended. Its
 * words fit the chosen kind. A browser that cannot hide the others shows both.
 */
function formerField(
  { config }: AppContext,
  { fields }: EditorView,
  problems: readonly Problem[],
): RawHtml {
  const labels = editorLabels(config);
  const words = (type: PageType, text: string) => html`<span data-kinds="${type}">${text}</span>`;
  return html`<div class="field"${onlyFor('former')}>
<label class="check"><input type="checkbox" id="f-former" name="former" value="true"${fields.former === 'true' ? html` checked` : ''}${fieldState(problems, 'f-former', 'f-former-hint')}> <span>${words('place', labels.former)}<span class="kind-hint"> / </span>${words('event-series', labels.ended)}</span></label>
<p class="hint" id="f-former-hint">${kindHint('Only for places and event series.')}Lists then show it last, and the map shows it only when “History” is on. ${words('place', 'Leave this unchecked if the page is about a building that’s still standing. ')}${words('event-series', 'Leave this unchecked if the event only takes a break, for example for the winter.')}</p>
</div>`;
}

/**
 * Menus for the categories of an event. Left out while the site has no event categories and
 * the page names none.
 */
function eventCategories(
  { config }: AppContext,
  { fields, vocabulary }: EditorView,
  problems: readonly Problem[],
): RawHtml | '' {
  const chosen = fields.eventCategories.filter((slug) => slug.trim());
  if (!vocabulary.eventCategories.length && !chosen.length) return '';
  const count = Math.max(MAX_EVENT_CATEGORIES, chosen.length);
  const state = fieldState(problems, 'f-event-category-1', 'f-event-categories-hint');
  const menus = Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    const selected = chosen[i] ?? '';
    const kept = notInUse(vocabulary, 'event-category', selected);
    return html`<select id="f-event-category-${n}" name="event_category_${n}" aria-label="Event category, choice ${n}"${state}>${option('', 'None', selected)}${kept ? option(selected, kept, selected) : ''}${vocabulary.eventCategories.map((e) => option(e.slug, e.name, selected))}</select>`;
  });
  return html`<div class="field field--choices"${onlyFor('event_categories')}>
<label for="f-event-category-1">${editorLabels(config).eventCategories}</label>
<p class="hint" id="f-event-categories-hint">${kindHint('Only for events and event series.')}Choose every one that fits.</p>
${menus}
</div>
`;
}

/** The place types under their groups. */
function placeTypeOptions(vocabulary: Vocabulary, selected: string): RawHtml {
  const kept = notInUse(vocabulary, 'place-type', selected);
  const groups = vocabulary.groups.map((g) => {
    const types = placeTypesOfGroup(vocabulary, g.slug);
    return types.length
      ? html`<optgroup label="${pluralName(g)}">${types.map((t) => option(t.slug, t.name, selected))}</optgroup>`
      : '';
  });
  return html`${option('', 'None', selected)}${kept ? option(selected, kept, selected) : ''}${groups}`;
}

function conflictNotice(
  ctx: AppContext,
  slug: string,
  { hunks, source }: EditorConflict,
  takesFocus: boolean,
): RawHtml {
  // Only the answer to a form is an alert.
  const state = source === 'since-sent' ? '' : takesFocus ? TAKES_FOCUS : html` role="alert"`;
  if (!hunks) return hiddenConflict(slug, source, state);
  const [title, text, changes] =
    source === undefined
      ? [
          'Someone else changed this page',
          'Another edit was published while you were editing. Your text is kept in the form below, but it doesn’t have their changes yet. Copy their changes into your text, then publish again.',
          'Their changes',
        ]
      : source === 'since-sent'
        ? [
            'This page changed after you sent your edit',
            'Another edit was published, so nobody can approve yours any more. The form below has your text, but it doesn’t have their changes yet. Copy their changes into your text, then publish it again.',
            'Their changes',
          ]
        : [
            'You already sent another version',
            html`You sent it ${sentAt(ctx, source)}. Your text is kept in the form below, but it doesn’t have the changes from that version. Copy what you want to keep into your text, then publish again. The new version replaces the other one.`,
            'Your changes in the other version',
          ];
  return html`<section class="notice notice--warning"${state}>
${icon('problem')}<h2>${title}</h2>
<p>${text}</p>
<h3>${changes}</h3>
${renderDiff(hunks)}
</section>`;
}

/** A conflict with a hidden version (decision 0031). The text of the form can have what was hidden. */
function hiddenConflict(
  slug: string,
  source: EditorConflict['source'],
  state: RawHtml | '',
): RawHtml {
  const isOwn = typeof source === 'object';
  return html`<section class="notice notice--warning"${state}>
${icon('problem')}<h2>${isOwn ? 'You already sent another version' : 'A moderator hid the version that you started from'}</h2>
<p>${
    isOwn
      ? html`A moderator hid the version of the page that you started from, so the changes can’t be shown here. Your text is kept in the form below. <a href="${editPath(slug)}" target="_blank">Open the other version ${NEW_TAB_WORDS}</a>, copy what you want to keep into your text, then publish again. The new version replaces the other one.`
      : html`The page has changed since, but the changes can’t be shown here. Your text is kept in the form below. <a href="${historyPath(slug)}" target="_blank">Open the page history ${NEW_TAB_WORDS}</a>, compare your text with the current version, then publish again. Don’t put back what was taken out of the page.`
  }</p>
</section>`;
}

function previewSection(preview: Preview, summary: string, body: string): RawHtml {
  // Without the script of the editor, this is where the author reads the hints.
  const hints = textHints(body);
  return html`<section class="editor-preview" aria-labelledby="preview-heading">
<h2 id="preview-heading">Preview</h2>
<p class="hint">Not published yet. Publish with the button below the form.</p>
${
  hints.length
    ? html`<div class="notice"><p>Check these in your text. You can publish it either way.</p>
<ul>${hints.map(({ words }) => html`<li>${words}</li>`)}</ul></div>\n`
    : ''
}${linkNotices(preview)}${
    preview.missingPhotos.length
      ? html`<div class="notice"><p>There’s no photo to show for these web addresses, so readers see nothing there. Check that you copied the whole line of the photo.</p>
<ul>${preview.missingPhotos.map((path) => html`<li><code>${path}</code></li>`)}</ul></div>\n`
      : ''
  }${leadSummary(summary, preview.hasText)}${mainPhoto(preview.mainPhoto)}<div class="page-body">
${raw(preview.html)}
</div>
</section>`;
}

// History and diffs

export interface HistoryView {
  slug: string;
  title: string;
  /** Null for a page that is not published, because its address leads nowhere. */
  pagePath: string | null;
  currentRevisionId: string | null;
  revisions: readonly RevisionSummary[];
  /** The questions that an edit answered, by the id of the edit. */
  answered?: ReadonlyMap<string, readonly AnsweredQuestion[]>;
  /** Only for a visitor who may protect the page. */
  protection?: PageRules;
}

export function renderHistory(ctx: AppContext, view: HistoryView): string {
  const body = html`${view.pagePath ? html`<p class="breadcrumb"><a href="${view.pagePath}">${view.title}</a></p>\n` : ''}<h1>History of “${view.title}”</h1>
<p class="editor-links"><a href="${editPath(view.slug)}">Edit this page</a>${view.protection ? html` <a href="${protectedPath(view.slug)}">Protection</a>` : ''}</p>
${view.protection?.needsApproval ? html`<p>This page is protected. Every change needs approval by a moderator or an admin.</p>\n` : ''}${
    view.revisions.length
      ? html`<ol class="history-list">${view.revisions.map(
          (r) => html`<li class="history-item history-item--${r.status}">
<a href="${revisionPath(view.slug, r.id)}"><time datetime="${r.createdAt}" data-relative>${formatDateTime(r.createdAt, ctx.config)}</time></a>
<span class="recent-meta">${r.authorName}</span>
${r.id === view.currentRevisionId ? html`<span class="badge">Current</span>` : r.hidden ? html`<span class="badge badge--hidden">Hidden</span>` : r.status === 'published' ? '' : html`<span class="badge">${statusLabel(r)}</span>`}
${r.hidden ? html`<p>${VERSION_HIDDEN}</p>` : ''}${r.summary ? html`<p>${r.summary}</p>` : ''}${answeredList(view.answered?.get(r.id))}${r.hidden ? '' : combinedNote(r)}
</li>`,
        )}</ol>`
      : html`<p class="empty">No revisions yet.</p>`
  }`;
  return appLayout(ctx, { title: `History of ${view.title}`, path: historyPath(view.slug), body });
}

/** What an edit answered, in the words that the edit keeps. */
function answeredList(answered: readonly AnsweredQuestion[] = []): RawHtml | '' {
  if (!answered.length) return '';
  return html`<ul class="history-answers">${answered.map(({ id, text }) =>
    text === null
      ? html`<li>Answered a question that was removed later</li>`
      : html`<li>Answered the question <a href="${questionPath(id)}">${text}</a></li>`,
  )}</ul>`;
}

const answeredSection = (answered: readonly AnsweredQuestion[] = []): RawHtml | '' =>
  answered.length
    ? html`<section>\n<h2>Questions</h2>\n${answeredList(answered)}\n</section>\n`
    : '';

/** The photos of a version of a page, as the visitor sees them. */
export interface RevisionPhotos {
  main: PhotoInText | undefined;
  /** From `renderPhotos`, without the main photo. */
  inText: string;
}

/** The photos below a heading, or nothing without any. */
function photosBelow(heading: RawHtml, photos: RevisionPhotos | null): RawHtml | '' {
  if (!photos || (!photos.main && !photos.inText)) return '';
  const { main, inText } = photos;
  return html`${heading}\n${main ? html`<p>Main photo:</p>\n${mainPhoto(main)}` : ''}${main && inText ? html`<p>In the text:</p>\n` : ''}${raw(inText)}\n`;
}

export interface RevisionView {
  slug: string;
  title: string;
  /** Null for a page that is not published, because its address leads nowhere. */
  pagePath: string | null;
  revision: RevisionSummary;
  /**
   * Changes from the revision before it, or null when the visitor may not see them: of a hidden version
   * or the one after it, of a rejected edit, or of one that its author replaced.
   */
  hunks: readonly DiffHunk[] | null;
  /** True if the visitor may see the text of this version, but the one before it is hidden. */
  previousIsHidden?: boolean;
  /** The photos of this version, or null when the visitor may not see the text. */
  photos: RevisionPhotos | null;
  isCurrent: boolean;
  /** The page's current revision. A restore starts from it. */
  currentRevisionId: string | null;
  /** The questions that this edit answered. */
  answered?: readonly AnsweredQuestion[];
  /** True if the visitor can restore this revision as a new edit. */
  canRestore: boolean;
  /** True if that edit then waits for a moderator. */
  needsModerator?: boolean;
  /** True if an edit by the visitor waits for review. The restore replaces it. */
  replacesOwn?: boolean;
  /** What a visitor who may hide versions can do on the page for that. Left out for everyone else. */
  hiding?: 'hide' | 'see-why' | 'read';
}

const HIDING_LINKS: Readonly<Record<NonNullable<RevisionView['hiding']>, string>> = {
  hide: 'Hide this version',
  'see-why': 'See why this version is hidden',
  read: 'Read this hidden version or show it again',
};

/** In place of the changes. */
function noChanges({ revision, previousIsHidden }: RevisionView): RawHtml {
  if (revision.hidden) return hiddenNote;
  if (previousIsHidden)
    return html`<p class="empty">A moderator hid the version before this one, so the changes can’t be shown.</p>`;
  return html`<p class="empty">${revision.replaced ? `${revision.authorName} sent a newer version of this edit.` : 'Reviewers rejected this edit.'} Only reviewers and the author can see its text.</p>`;
}

export function renderRevision(ctx: AppContext, view: RevisionView): string {
  const { revision } = view;
  const when = formatDateTime(revision.createdAt, ctx.config);
  // Someone who may not see a rejected edit gets no title either, because it is a part of the text.
  const title = view.pagePath
    ? html`<a href="${view.pagePath}">${view.title}</a> `
    : view.hunks || view.previousIsHidden
      ? html`${view.title} `
      : '';
  // Nobody can report a text that they can't read.
  const report =
    view.photos && reportLink(ctx, { kind: 'version', target: revision.id }, 'version');
  const body = html`<p class="breadcrumb">${title}<a href="${historyPath(view.slug)}">History</a></p>
<h1>Edit from ${when}</h1>
<p class="recent-meta">By ${revision.authorName}. ${statusLabel(revision)}${view.isCurrent ? ', the current version' : ''}.</p>
${view.hiding ? html`<p class="editor-links"><a href="${hideVersionPath(revision.id)}">${HIDING_LINKS[view.hiding]}</a></p>\n` : ''}${revision.hidden ? '' : combinedNote(revision)}${revision.summary ? html`<p>${revision.summary}</p>\n` : ''}<h2>${revision.parentRevisionId ? 'Changes from the previous version' : 'First version'}</h2>
${view.hunks ? renderDiff(view.hunks) : noChanges(view)}
${answeredSection(view.answered)}${photosBelow(html`<h2>Photos in this version</h2>`, view.photos)}${
    view.canRestore
      ? html`<form class="form" method="post" action="${revisionPath(view.slug, revision.id)}/restore">
${csrfField(ctx)}
<input type="hidden" name="base_revision_id" value="${view.currentRevisionId ?? ''}">
<p>${view.needsModerator ? 'Restoring sends this version as a new edit. Every change to this page needs approval, so readers see it after a moderator or an admin approves it.' : 'Restoring publishes this version again as a new edit.'}${view.replacesOwn ? ' It replaces your own edit that’s waiting for review.' : ''} The history keeps every version.</p>
<div class="form-actions"><button type="submit">Restore this version</button></div>
</form>`
      : ''
  }${report && html`\n<p class="hint">${report}</p>`}`;
  return appLayout(ctx, {
    title: `Edit to ${view.title}`,
    path: revisionPath(view.slug, revision.id),
    body,
  });
}

// Review

/** What a reviewer can do with an edit whose page changed after it was sent. */
export type StaleEdit =
  /** They can approve it together with the newer changes. The form says which result it showed. */
  | { kind: 'ready'; currentRevisionId: string; hash: string }
  /** Both changed the same part of the page. */
  | { kind: 'overlap' }
  /** The page has all of its changes. */
  | { kind: 'contained' }
  /** Together, they make a page with these problems. */
  | { kind: 'invalid'; errors: readonly string[] }
  /** Nobody can say what it changed, because the version before it is hidden. */
  | { kind: 'unknown' };

export interface ReviewItem {
  revision: RevisionSummary;
  title: string;
  pagePath: string;
  /**
   * Changes from the revision the author started from, or from the page as it is now for an edit that
   * can be approved together with newer changes. Null if a moderator hid that revision.
   */
  hunks: readonly DiffHunk[] | null;
  /** The photos that the edit adds. A new choice of the main photo is one of them. Null like `hunks`. */
  photos: RevisionPhotos | null;
  /** True if the edit waits for a moderator, whoever made it. Trusted editors don't get it. */
  needsApproval: boolean;
  /** Set if the page changed after the author started (decision 0035). */
  stale: StaleEdit | null;
  /** True if the visitor made the edit. */
  isOwn?: boolean;
  /** The open questions that the approval closes. */
  questions?: readonly Question[];
  /** The versions that the author sent before this one. Nobody reviews them. */
  replaced?: readonly RevisionSummary[];
}

export function renderReviewQueue(
  ctx: AppContext,
  items: readonly ReviewItem[],
  photos: readonly Photo[],
  questions: readonly Question[] = [],
  answers: readonly AnswerToQuestion[] = [],
  corrections: readonly CorrectionToReview[] = [],
  reports: readonly ReportGroup[] = [],
): string {
  // With more than one kind, each has a heading of its own above its items.
  const hasOthers = [reports, photos, corrections, questions, answers].some(
    (kind) => kind.length > 0,
  );
  const heading = hasOthers ? 'h3' : 'h2';
  const below = hasOthers ? 'h4' : 'h3';
  const body = html`<h1>Review queue</h1>
<p>New accounts’ first edits, photos, photo corrections, questions and answers come here for review${ctx.moderation?.protectsPages ? ', and so do edits of protected pages' : ''}. Approve one to publish it. Reject spam, vandalism, edits that break the page, and photos that the site may not show.${ctx.moderation?.openReports === undefined ? '' : ' Reports from readers are here too.'}</p>
${reports.length ? html`<h2>Reports</h2>\n${openReports(ctx, reports)}\n` : ''}${photos.length ? html`<h2>Photos</h2>\n${waitingPhotos(ctx, photos)}\n` : ''}${corrections.length ? html`<h2>Photo corrections</h2>\n${waitingCorrections(ctx, corrections)}\n` : ''}${questions.length ? html`<h2>Questions</h2>\n${waitingQuestions(ctx, questions)}\n` : ''}${answers.length ? html`<h2>Answers</h2>\n${waitingAnswers(ctx, answers)}\n` : ''}${hasOthers && items.length ? html`<h2>Edits</h2>\n` : ''}${
    items.length
      ? html`<ol class="review-list">${items.map(
          (item) => html`<li class="review-item">
<${heading}><a href="${item.pagePath}">${item.title}</a></${heading}>
<p class="recent-meta">${item.revision.authorName}, <time datetime="${item.revision.createdAt}" data-relative>${formatDateTime(item.revision.createdAt, ctx.config)}</time>${item.revision.parentRevisionId ? '' : ', a new page'}</p>
${item.needsApproval ? html`<p class="hint">This page is protected, so only a moderator or an admin can review this edit.</p>\n` : ''}${replacedVersions(ctx, item)}${item.revision.summary ? html`<p>${item.revision.summary}</p>\n` : ''}${item.hunks ? renderDiff(item.hunks) : html`<p class="empty">A moderator hid the version that this edit started from, so the changes can’t be shown.</p>`}
${photosBelow(html`<${below}>Photos that this edit adds</${below}>`, item.photos)}${item.questions?.length ? html`<${below}>Questions that this edit answers</${below}>\n<ul>${item.questions.map((q) => html`<li><a href="${questionPath(q.id)}">${q.text}</a></li>`)}</ul>\n` : ''}${item.stale ? staleNotice(ctx, item, item.stale) : ''}${ctx.moderation?.hidesVersions ? html`<p class="hint"><a href="${hideVersionPath(item.revision.id)}" aria-label="Hide this edit to ${item.title}">Hide this edit</a> if it has private details. That rejects it too.</p>\n` : ''}<form class="form-actions form-actions--apart" method="post" action="${REVIEW_PATH}/${item.revision.id}">
${csrfField(ctx)}
${item.stale?.kind === 'ready' ? html`<input type="hidden" name="current_revision_id" value="${item.stale.currentRevisionId}">\n<input type="hidden" name="result_hash" value="${item.stale.hash}">\n` : ''}${item.stale && item.stale.kind !== 'ready' ? '' : html`<button class="button-primary" type="submit" name="action" value="approve" aria-label="Approve edit to ${item.title}">Approve</button>\n`}<button type="submit" name="action" value="reject" aria-label="Reject edit to ${item.title}">Reject</button>
</form>
</li>`,
        )}</ol>`
      : hasOthers
        ? ''
        : html`<p class="empty">Nothing is waiting for review.</p>`
  }${ctx.moderation?.openReports === undefined ? '' : html`\n<p class="hint"><a href="${REPORTS_PATH}">Closed reports</a></p>`}`;
  return appLayout(ctx, { title: 'Review queue', path: REVIEW_PATH, body });
}

function staleNotice(ctx: AppContext, { revision, isOwn }: ReviewItem, stale: StaleEdit): RawHtml {
  const sender = isOwn ? 'you' : revision.authorName;
  if (stale.kind === 'ready')
    return html`<p class="notice">The page changed after ${sender} sent this edit. The comparison above shows what the edit changes on the page as it is now. If you approve it, readers get the newer changes and this edit together.</p>\n`;
  const again = isOwn
    ? html`<a href="${editPath(revision.slug)}">Open your edit in the editor</a> to put both together and send it again.`
    : `When ${revision.authorName} opens the editor of this page, it helps them put both together and send the edit again. You can wait for that. Or reject the edit, and make the change yourself if it’s still worth making.`;
  const words: Record<Exclude<StaleEdit['kind'], 'ready'>, HtmlValue> = {
    overlap: html`Someone changed the same part of the page after ${sender} sent this edit, so you can’t approve it as it is. ${again}`,
    invalid: html`The page changed after ${sender} sent this edit, and both changes don’t work together, so you can’t approve it as it is: ${stale.kind === 'invalid' ? problemTexts(ctx.config, stale.errors).join(' ') : ''} ${again}`,
    contained:
      'The page already has everything that this edit changes, so there’s nothing to approve. Reject it to take it off this list.',
    unknown:
      'The page changed after this edit was made, so you can’t approve it as it is. Reject it, and make the change yourself if it’s still worth making.',
  };
  return html`<p class="notice notice--warning">${icon('problem')}${words[stale.kind]}</p>\n`;
}

function replacedVersions(ctx: AppContext, { revision, replaced = [] }: ReviewItem): RawHtml | '' {
  if (!replaced.length) return '';
  const isOne = replaced.length === 1;
  const links = replaced.map(
    ({ slug, id, createdAt }, i) =>
      html`${i ? ', ' : ''}<a href="${revisionPath(slug, id)}">${formatDateTime(createdAt, ctx.config)}</a>`,
  );
  return html`<p>${revision.authorName} sent this in place of ${isOne ? 'an earlier version' : 'earlier versions'} (${links}), so you only need to review this one. If you reject it, the earlier ${isOne ? 'version is' : 'versions are'} rejected too.</p>\n`;
}
