import type {
  Answer,
  AnsweringEdit,
  Area,
  PageLink,
  Question,
  QuestionAction,
  QuestionChange,
  QuestionFormFields,
  QuestionStep,
  QuestionType,
} from '@local-gazetteer/core';
import {
  EMPTY_QUESTION_FORM,
  MAX_QUESTION_LENGTH,
  QUESTIONS_PATH,
  QUESTION_TYPES,
  SYSTEM_ACCOUNT_ID,
  isPublicQuestion,
  needsEdit,
  questionPath,
  routesFor,
} from '@local-gazetteer/core';
import { answerState, answersBelow } from './answer-pages.js';
import type { AppContext } from './app-layout.js';
import {
  REASON_PROBLEMS,
  appLayout,
  csrfField,
  errorList,
  fieldState,
  option,
  tieProblems,
} from './app-layout.js';
import { revisionPath } from './paths.js';
import type { RenderContext, VocabularyContext } from './context.js';
import { formatDate, formatDateTime } from './context.js';
import {
  decisionForm,
  pageLinks,
  pastChanges,
  reasonId,
  reviewForm,
  shortText,
} from './decisions.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { renderLayout } from './layout.js';
import { licenseLink } from './links.js';
import { questionsWords } from './listing-descriptions.js';
import {
  ALL_QUESTIONS_PATH,
  ALL_QUESTIONS_TITLE,
  moderatedQuestionPath,
} from './moderation-menu.js';
import { ACCOUNT_PATH } from './paths.js';
import {
  ANSWERS_TO_ADD_TITLE,
  NEW_QUESTION_PATH,
  OWN_QUESTIONS_PATH,
  QUESTION_TYPE_LABELS,
  answerFormPath,
  askPath,
  editToAnswerPath,
  needsEditBadge,
  questionKind,
} from './question-section.js';
import { reportLink } from './report-link.js';

/** The pages of the questions: for readers, for the author and for moderators (decision 0027). */

export const ownQuestionPath = (id: string) => `${OWN_QUESTIONS_PATH}/${id}`;
/** Where the author takes a question back. */
export const withdrawPath = (id: string) => `${ownQuestionPath(id)}/withdraw`;

const LIST_TITLE = 'Open questions';

// For readers. The answer is the same for everyone.

export interface QuestionListView {
  /** One page of the questions, newest first. */
  questions: readonly Question[];
  filter: {
    type?: QuestionType;
    area?: string;
    /** Only those with an answer that nobody has worked into the page yet. */
    needsEdit?: boolean;
  };
  /** The page that all the questions are about, for the list of one page. It has no filters. */
  about?: PageLink;
  page: number;
  hasNext: boolean;
}

/** The address of a list with these filters. The defaults are left out, so each list has one address. */
export function questionListPath(
  { type, area, needsEdit: onlyAnswered }: QuestionListView['filter'],
  { about, page = 1 }: { about?: string; page?: number } = {},
): string {
  const query = new URLSearchParams({
    ...(about ? { about } : {}),
    ...(type && !about ? { type } : {}),
    ...(area && !about ? { area } : {}),
    ...(onlyAnswered && !about ? { show: 'answered' } : {}),
    ...(page > 1 ? { page: String(page) } : {}),
  }).toString();
  return `${QUESTIONS_PATH}${query && `?${query}`}`;
}

/** The open questions of the whole site, or those about one page. */
export function renderQuestions(ctx: VocabularyContext, view: QuestionListView): string {
  const { about, filter, page, questions } = view;
  const title = about
    ? `Open questions about “${about.title}”`
    : filter.needsEdit
      ? ANSWERS_TO_ADD_TITLE
      : LIST_TITLE;
  const isFiltered = Boolean(about ?? filter.type ?? filter.area ?? filter.needsEdit);
  const empty =
    page > 1
      ? 'No more questions.'
      : isFiltered && !about
        ? 'No open questions match what you chose.'
        : 'There are no open questions right now.';
  const to = (n: number) => questionListPath(filter, { about: about?.slug ?? '', page: n });
  const body = html`${about ? html`<p class="breadcrumb"><a href="${QUESTIONS_PATH}">${LIST_TITLE}</a></p>\n` : ''}<h1>${title}${page > 1 ? `, page ${page}` : ''}</h1>
${
  about
    ? html`<p class="editor-links"><a href="${pathOf(ctx, about.slug)}">Go to the page</a> <a href="${askPath(about.slug)}">Ask a question about this page</a></p>`
    : html`<p>${filter.needsEdit ? 'People answered these questions, but the pages still need an edit. Open a question to read its answers.' : 'If you know the answer to one of these, open it and write what you know. To ask something yourself, open the page that it’s about.'}</p>
${filterForm(ctx, filter)}`
}
${
  questions.length
    ? html`<ol class="recent-list question-list">${questions.map(
        (question) => html`<li><a href="${questionPath(question.id)}">${question.text}</a>
${about ? '' : html`<p>About <a href="${pathOf(ctx, question.pageSlug)}">${question.pageTitle}</a></p>\n`}<span class="recent-meta">${questionKind(question)}</span>
${needsEdit(question) ? html`<p>${needsEditBadge}</p>\n` : ''}${asked(ctx, question)}</li>`,
      )}</ol>`
    : html`<p class="empty">${empty}</p>`
}
${pageLinks(to, view, 'questions')}`;
  return renderLayout(ctx, {
    title,
    description: questions.length ? questionsWords(ctx) : null,
    path: QUESTIONS_PATH,
    body,
    // The questions of a list with filters are all in the list without.
    noindex: isFiltered || page > 1,
  });
}

function filterForm(
  ctx: VocabularyContext,
  { type, area, needsEdit: onlyAnswered }: QuestionListView['filter'],
): RawHtml {
  const areas: readonly Area[] = ctx.vocabulary.areas;
  return html`<form class="question-filter" aria-label="Filter the questions" action="${QUESTIONS_PATH}" method="get">
<div class="field">
<label for="q-type">What it’s about</label>
<select id="q-type" name="type"><option value="">Anything</option>${QUESTION_TYPES.map((t) => option(t, QUESTION_TYPE_LABELS[t], type ?? ''))}</select>
</div>
${
  areas.length
    ? html`<div class="field">
<label for="q-area">${ctx.config.labels.area}</label>
<select id="q-area" name="area"><option value="">Any</option>${areas.map((a) => option(a.slug, a.name, area ?? ''))}</select>
</div>
`
    : ''
}<div class="field">
<label for="q-show">Answers</label>
<select id="q-show" name="show"><option value="">Any</option>${option('answered', 'Has an answer', onlyAnswered ? 'answered' : '')}</select>
</div>
<div class="form-actions"><button class="button-primary" type="submit">Show questions</button></div>
</form>`;
}

/** Both kinds of answers. */
export interface Replies {
  /** In plain words. */
  answers: readonly Answer[];
  /** The edits that answered the question. */
  edits: readonly AnsweringEdit[];
}

/**
 * A public question at its own address, which stays after the question is closed. The flag follows
 * `answers` and not the count of the question, which another query can have read a moment earlier.
 */
export function renderQuestion(
  ctx: VocabularyContext,
  question: Question,
  { answers, edits }: Replies,
): string {
  const isOpen = question.status === 'open';
  const words = answers.length ? 'question and its answers' : 'question';
  const report = reportLink(ctx, { kind: 'question', target: question.id }, words);
  const page = html`<a href="${pathOf(ctx, question.pageSlug)}">${question.pageTitle}</a>`;
  const body = html`<p class="breadcrumb"><a href="${QUESTIONS_PATH}">${LIST_TITLE}</a></p>
<h1>Question about “${question.pageTitle}”</h1>
<p class="page-summary question-text">${question.text}</p>
<p>${statusBadge({ ...question, answerCount: answers.length })}</p>
${closedBecause(question, { answers, edits })}${questionFacts(ctx, question, page)}
${answersBelow(ctx, answers)}${editList(ctx, question, edits)}${isOpen ? waysToAnswer(question, answers.length > 0) : ''}${report && html`<p class="hint">${report}</p>\n`}<p class="hint"><a href="${moderatedQuestionPath(question.id)}">Moderate this ${words}</a></p>`;
  return renderLayout(ctx, {
    title: `Question: ${shortText(question.text)}`,
    description: question.text,
    path: questionPath(question.id),
    body,
    // Nobody who searches the web gains anything from a question that has no answer and gets none.
    noindex: !isOpen && (question.closedAs !== 'answered' || !(answers.length || edits.length)),
  });
}

/** Once there is an answer, the page needs an edit more than it needs another answer. */
function waysToAnswer(question: Question, hasAnswers: boolean): RawHtml {
  const [write, edit] = hasAnswers
    ? ['Write another answer', 'Add the answer to the page']
    : ['Answer this question', 'Answer by editing the page'];
  const style = (isMain: boolean) => `button ${isMain ? 'button-primary' : 'button-secondary'}`;
  const links = [
    html`<a class="${style(!hasAnswers)}" href="${answerFormPath(question)}">${write}</a>`,
    html`<a class="${style(hasAnswers)}" href="${editToAnswerPath(question)}">${edit}</a>`,
  ];
  const [first, second] = hasAnswers ? links.reverse() : links;
  return html`<p class="page-actions">${first} ${second}</p>\n`;
}

/** Why a question is closed. Nothing if an edit answered it, because the list of edits says so. */
function closedBecause({ status, closedAs }: Question, { answers, edits }: Replies): RawHtml | '' {
  if (status !== 'closed') return '';
  const why = () => {
    switch (closedAs) {
      case 'duplicate':
        return 'This question is closed because someone had already asked the same thing.';
      case 'unanswerable':
        // An answer that waited can go live after the question was closed.
        return answers.length
          ? 'This question was closed before it had an answer.'
          : 'This question is closed because nobody could answer it.';
      default:
        if (edits.length) return null;
        return answers.length
          ? 'This question is closed because it has an answer and the page needs no edit.'
          : 'This question is closed. Its answer was removed later.';
    }
  };
  const words = why();
  return words === null ? '' : html`<p>${words}</p>\n`;
}

/** The edits that answered a question. It can be open again. */
function editList(
  ctx: RenderContext,
  { pageSlug }: Question,
  edits: readonly AnsweringEdit[],
): RawHtml | '' {
  if (!edits.length) return '';
  return html`<section>
<h2>${edits.length === 1 ? 'The edit that answered it' : 'The edits that answered it'}</h2>
<ul>${edits.map((a) => html`<li><a href="${revisionPath(pageSlug, a.revisionId)}">Edit by ${a.authorName}, <time datetime="${a.at}" data-relative>${formatDateTime(a.at, ctx.config)}</time></a></li>`)}</ul>
</section>
`;
}

function questionFacts(
  ctx: RenderContext,
  question: Question,
  page: RawHtml,
  { isForModerators = false } = {},
): RawHtml {
  const time = html`<time datetime="${question.createdAt}" data-relative>${formatDate(question.createdAt, ctx.config)}</time>`;
  return html`<dl class="account-facts">
<div><dt>Page</dt><dd>${page}</dd></div>
<div><dt>Part of the page</dt><dd>${question.section ?? WHOLE_PAGE}</dd></div>
<div><dt>What it’s about</dt><dd>${QUESTION_TYPE_LABELS[question.type]}</dd></div>
<div>${
    isImported(question)
      ? html`<dt>Asked</dt><dd>${time}${isForModerators ? `, ${FROM_IMPORT}` : ''}</dd>`
      : html`<dt>Asked by</dt><dd>${question.authorName}, ${time}</dd>`
  }</div>
</dl>`;
}

// Asking

export interface AskView {
  /** The page that the question is about. */
  page: PageLink;
  /** The headings that the page has now. */
  sections: readonly string[];
  /** What someone typed, after a problem. */
  fields?: QuestionFormFields;
  errors?: readonly string[];
}

/** The fields that each problem is about. The words come from `checkQuestionForm` in core. */
const QUESTION_PROBLEMS = {
  'q-text': /^Write your question\.|^Your question is too long\. /,
  // The link leads to the first button, and the whole set names the problem.
  'q-missing': /^Choose what your question is about\./,
  'q-types': /^Choose what your question is about\./,
  'q-section': /^The page has no section /,
};

const WHOLE_PAGE = 'The whole page';

export function renderAskQuestion(ctx: AppContext, view: AskView): string {
  const { page, sections, fields = EMPTY_QUESTION_FORM } = view;
  const title = `Ask a question about “${page.title}”`;
  const problems = tieProblems(view.errors ?? [], QUESTION_PROBLEMS);
  const license = licenseLink(ctx);
  // The menu keeps a heading that is gone, so that the author sees which one it was.
  const headings =
    fields.section && !sections.includes(fields.section) ? [fields.section, ...sections] : sections;
  const form = html`<form class="form" method="post" action="${NEW_QUESTION_PATH}">
${csrfField(ctx)}
<input type="hidden" name="page" value="${page.slug}">
<div class="field">
<label for="q-text">Your question</label>
<p class="hint" id="q-text-hint">Don’t ask for private details about living people. You can’t change the question later, but you can withdraw it and ask again.</p>
<textarea id="q-text" name="text" rows="3" required maxlength="${MAX_QUESTION_LENGTH}"${fieldState(problems, 'q-text', 'q-text-hint')}>
${fields.text}</textarea>
</div>
<fieldset id="q-types" role="radiogroup"${fieldState(problems, 'q-types')}>
<legend>What’s it about?</legend>
${QUESTION_TYPES.map((type) => html`<label class="check"><input type="radio" id="q-${type}" name="type" value="${type}" required${fields.type === type ? html` checked` : ''}> <span>${QUESTION_TYPE_LABELS[type]}</span></label>\n`)}</fieldset>
${
  headings.length
    ? html`<div class="field">
<label for="q-section">Part of the page</label>
<select id="q-section" name="section"${fieldState(problems, 'q-section')}>${option('', WHOLE_PAGE, fields.section)}${headings.map((heading) => option(heading, heading, fields.section))}</select>
</div>
`
    : ''
}<p class="hint">Everyone can read your question, with your name.${license ? html` By asking it, you agree to release it under ${license}.` : ''}</p>
<div class="form-actions"><button class="button-primary" type="submit">Ask this question</button> <a href="${pathOf(ctx, page.slug)}">Cancel</a></div>
</form>`;
  const body = html`<p class="breadcrumb"><a href="${pathOf(ctx, page.slug)}">${page.title}</a></p>
<h1>${title}</h1>
${errorList(problems, form)}
${form}`;
  return appLayout(ctx, { title, path: NEW_QUESTION_PATH, body });
}

// For the author

export interface QuestionPagesView {
  /** One page of the questions, newest first. */
  questions: readonly Question[];
  page: number;
  hasNext: boolean;
}

export function renderOwnQuestions(ctx: AppContext, view: QuestionPagesView): string {
  const title = 'Your questions';
  const body = html`<p class="breadcrumb"><a href="${ACCOUNT_PATH}">Your account</a></p>
<h1>${title}${view.page > 1 ? `, page ${view.page}` : ''}</h1>
${ownQuestionList(ctx, view.questions)}
${pageLinks((n) => (n > 1 ? `${OWN_QUESTIONS_PATH}?page=${n}` : OWN_QUESTIONS_PATH), view, 'questions')}`;
  return appLayout(ctx, { title, path: OWN_QUESTIONS_PATH, body });
}

/** The questions of the visitor with their state. The account page shows the latest ones. */
export function ownQuestionList(ctx: AppContext, questions: readonly Question[]): RawHtml {
  return stateList(ctx, questions, {
    href: ownQuestionPath,
    empty: 'You haven’t asked any questions yet.',
  });
}

/** What became of a question, for the person who asked it. */
function statusForAuthor(ctx: AppContext, question: Question, { edits }: Replies): RawHtml {
  const page = html`<a href="${pathOf(ctx, question.pageSlug)}">${question.pageTitle}</a>`;
  switch (question.status) {
    case 'waiting':
      return html`Your question is waiting for review. Until someone approves it, only you and the reviewers can see it.`;
    case 'open':
      return needsEdit(question)
        ? html`Your question has an answer. It stays open until someone adds the answer to the page ${page}.`
        : html`Everyone can see your question at the end of the page ${page}.`;
    case 'closed':
      return question.closedAs === 'answered'
        ? edits.length
          ? html`Someone answered your question by editing the page ${page}.`
          : html`Your question was answered. The page ${page} needs no edit, so an editor closed the question.`
        : question.closedAs === 'duplicate'
          ? html`An editor closed your question because someone had already asked the same thing.`
          : html`An editor closed your question because nobody could answer it.`;
    case 'rejected':
      return html`A reviewer decided not to publish your question.`;
    case 'hidden':
      return html`A moderator took your question off the site.`;
    case 'withdrawn':
      return html`You withdrew this question, so readers can’t see it.`;
  }
}

/** A question as its author sees it, for example right after asking it. */
export function renderOwnQuestion(
  ctx: AppContext,
  question: Question,
  replies: Replies,
  errors: readonly string[] = [],
): string {
  const title = 'Your question';
  const problems = tieProblems(errors, {});
  const canWithdraw = question.status === 'waiting' || question.status === 'open';
  const form = html`<section>
<h2>Withdraw this question</h2>
<p>${question.status !== 'open' ? '' : needsEdit(question) ? 'Readers won’t see it or its answers anymore. ' : 'Readers won’t see it anymore. '}You can’t undo this, but you can always ask again.</p>
<form class="form" method="post" action="${withdrawPath(question.id)}">
${csrfField(ctx)}
<div class="form-actions"><button type="submit">Withdraw this question</button></div>
</form>
</section>
`;
  const isPublic = isPublicQuestion(question);
  const body = html`<p class="breadcrumb"><a href="${OWN_QUESTIONS_PATH}">Your questions</a></p>
<h1>${title}</h1>
${errorList(problems, form)}
<p class="page-summary question-text">${question.text}</p>
<p>${statusBadge(question)}</p>
<p>${statusForAuthor(ctx, question, replies)}</p>
${isPublic ? html`${answersBelow(ctx, replies.answers)}${editList(ctx, question, replies.edits)}` : ''}<p class="editor-links">${isPublic ? html`<a href="${questionPath(question.id)}">Go to the public page of this question</a> ` : ''}<a href="${askPath(question.pageSlug)}">Ask another question about this page</a></p>
${canWithdraw ? form : ''}`;
  return appLayout(ctx, { title, path: ownQuestionPath(question.id), body });
}

// For reviewers and moderators

export function renderModeratedQuestions(ctx: AppContext, view: QuestionPagesView): string {
  const body = html`<h1>${ALL_QUESTIONS_TITLE}${view.page > 1 ? `, page ${view.page}` : ''}</h1>
<p>All questions, newest first. Open one to hide it or one of its answers, or to show them again.</p>
${stateList(ctx, view.questions, {
  href: moderatedQuestionPath,
  empty: 'There are no questions yet.',
  isForModerators: true,
})}
${pageLinks((n) => (n > 1 ? `${ALL_QUESTIONS_PATH}?page=${n}` : ALL_QUESTIONS_PATH), view, 'questions')}`;
  return appLayout(ctx, { title: ALL_QUESTIONS_TITLE, path: ALL_QUESTIONS_PATH, body });
}

/** The questions in the review queue. */
export function waitingQuestions(ctx: AppContext, questions: readonly Question[]): RawHtml {
  return html`<p>Reject spam, and questions that ask for private details about living people.</p>
<ol class="review-list">${questions.map(
    (question) => html`<li class="review-item">
<h3><a href="${moderatedQuestionPath(question.id)}">${question.text}</a></h3>
<p>About <a href="${pathOf(ctx, question.pageSlug)}">${question.pageTitle}</a></p>
<p class="recent-meta">${questionKind(question)}</p>
<p class="recent-meta">${askedBy(ctx, question)}</p>
${reviewForm(ctx, { ...ofQuestion(question), hiddenName: question.text })}
</li>`,
  )}</ol>`;
}

const ofQuestion = ({ id, version }: Question) => ({
  path: moderatedQuestionPath(id),
  version,
  name: 'this question',
});

/** A decision that did not go through, shown again. */
export interface SentQuestionDecision {
  action: QuestionAction;
  reason: string;
  errors: readonly string[];
}

export interface ModeratedQuestionView {
  question: Question;
  /** What the visitor may do with the question now. */
  actions: readonly QuestionAction[];
  /** The answers that the visitor may see, in any state. */
  answers: readonly Answer[];
  edits: readonly AnsweringEdit[];
  /** The decisions so far, newest first. */
  changes: readonly QuestionChange[];
  sent?: SentQuestionDecision;
}

const STATUS_FOR_MODERATORS: Record<Question['status'], string> = {
  waiting: 'This question is waiting for review. Readers can’t see it.',
  open: 'Everyone can see this question at the end of its page.',
  closed: 'This question is closed. Everyone can still see it at its own web address.',
  rejected: 'This question was rejected. Readers never saw it.',
  hidden: 'This question is hidden. Readers can’t see it.',
  withdrawn: 'The person who asked this question withdrew it. Readers can’t see it.',
};

export function renderModeratedQuestion(ctx: AppContext, view: ModeratedQuestionView): string {
  const { question, actions, changes, sent } = view;
  const title = `Question about “${question.pageTitle}”`;
  const problems = tieProblems(sent?.errors ?? [], {
    [reasonId(sent?.action ?? '')]: REASON_PROBLEMS,
  });
  const forms = html`${actions.includes('approve') ? reviewForm(ctx, ofQuestion(question)) : ''}
${actions.includes('close-duplicate') ? closeForm(ctx, question, actions) : ''}${ON_THEIR_OWN.filter(
    (action) => actions.includes(action),
  ).map((action) =>
    decisionForm(ctx, {
      path: moderatedQuestionPath(question.id),
      action,
      ...DECISIONS[action],
      version: String(question.version),
      ...(needsReason(action) && {
        reason: { value: sent?.action === action ? sent.reason : '', problems },
      }),
    }),
  )}`;
  const page = html`<a href="${pathOf(ctx, question.pageSlug)}">${question.pageTitle}</a>`;
  const body = html`<h1>${title}</h1>
${errorList(problems, forms)}
<p class="page-summary question-text">${question.text}</p>
<p>${statusBadge(question)}</p>
<p>${STATUS_FOR_MODERATORS[question.status]}${isPublicQuestion(question) ? html` <a href="${questionPath(question.id)}">Go to the public page of this question</a>` : ''}</p>
${questionFacts(ctx, question, page, { isForModerators: true })}
${answersBelow(ctx, view.answers, answerState)}${editList(ctx, question, view.edits)}${forms}
${pastChanges(ctx, changes, DONE)}`;
  return appLayout(ctx, { title, path: moderatedQuestionPath(question.id), body });
}

const DONE: Record<QuestionStep, string> = {
  approve: 'approved the question',
  reject: 'rejected the question',
  'close-answered': 'closed the question because its answers are enough',
  'close-duplicate': 'closed the question as a duplicate',
  'close-unanswerable': 'closed the question because nobody could answer it',
  reopen: 'opened the question again',
  hide: 'hid the question',
  show: 'showed the question again',
  withdraw: 'asked the question, and withdrew it',
};

/** The ways to close a question without an edit. `actions` has those that fit its answers. */
function closeForm(
  ctx: AppContext,
  question: Question,
  actions: readonly QuestionAction[],
): RawHtml {
  const isAnswered = actions.includes('close-answered');
  const buttons = CLOSING.filter((action) => actions.includes(action));
  return html`<section>
<h2>Close this question without an edit</h2>
<p>${isAnswered ? 'If the answers have something for the page, edit the page instead. ' : ''}Closing takes the question off the page and the list of open questions. Its own page stays${isAnswered ? ' with the answers' : ''}, and says why the question is closed.</p>
<form class="form-actions" method="post" action="${moderatedQuestionPath(question.id)}">
${csrfField(ctx)}
<input type="hidden" name="version" value="${question.version}">
${buttons.map((action) => html`<button type="submit" name="action" value="${action}">${DECISIONS[action].title}</button>\n`)}</form>
</section>
`;
}

const CLOSING = [
  'close-answered',
  'close-duplicate',
  'close-unanswerable',
] as const satisfies readonly QuestionAction[];

/** The decisions with a form of their own. */
const ON_THEIR_OWN = ['reopen', 'hide', 'show'] as const satisfies readonly QuestionAction[];

const needsReason = (action: QuestionAction) => action === 'hide' || action === 'show';

const DECISIONS: Record<QuestionAction, { title: string; about: string }> = {
  approve: { title: 'Approve this question', about: 'Everyone will be able to see it.' },
  reject: { title: 'Reject this question', about: 'Readers won’t see it.' },
  'close-answered': {
    title: 'Close this question as answered',
    about: 'Its own page stays, with the answers.',
  },
  'close-duplicate': {
    title: 'Close this question as a duplicate',
    about: 'Its own page stays and says that someone had already asked the same thing.',
  },
  'close-unanswerable': {
    title: 'Close this question as unanswerable',
    about: 'Its own page stays and says that nobody could answer it.',
  },
  reopen: {
    title: 'Open this question again',
    about: 'It goes back to the page and to the list of open questions.',
  },
  hide: {
    title: 'Hide this question',
    about: 'Readers won’t see it anymore. A moderator can show it again.',
  },
  show: { title: 'Show this question', about: 'Everyone will be able to see it.' },
};

/** For someone who is signed out: the decision they sent, with nothing about the question. */
export function renderUnsavedQuestionDecision(
  ctx: AppContext,
  view: SentQuestionDecision & { id: string; version: string },
): string {
  const title = 'Your decision isn’t saved';
  const problems = tieProblems(view.errors, {});
  const { action } = view;
  const form = decisionForm(ctx, {
    path: moderatedQuestionPath(view.id),
    action,
    ...DECISIONS[action],
    version: view.version,
    ...(needsReason(action) && { reason: { value: view.reason, problems } }),
  });
  const body = html`<h1>${title}</h1>
${errorList(problems, form)}
${form}`;
  return appLayout(ctx, { title, path: moderatedQuestionPath(view.id), body });
}

// Shared parts

const pathOf = ({ config }: RenderContext, slug: string) => routesFor(config).pagePath(slug);

/** The state in a few words. */
function statusBadge(question: Question): RawHtml {
  const { status, closedAs } = question;
  if (needsEdit(question)) return needsEditBadge;
  const words: Record<Question['status'], string> = {
    waiting: 'Waiting for review',
    open: 'Open',
    closed:
      closedAs === 'answered'
        ? 'Answered'
        : closedAs === 'duplicate'
          ? 'Closed as a duplicate'
          : 'Closed without an answer',
    rejected: 'Rejected',
    hidden: 'Hidden',
    withdrawn: 'Withdrawn',
  };
  return html`<span class="badge badge--${status}">${words[status]}</span>`;
}

const asked = (ctx: RenderContext, { createdAt }: Question) =>
  html`<time class="recent-meta" datetime="${createdAt}" data-relative>${formatDate(createdAt, ctx.config, 'short')}</time>`;

/**
 * An import has no author that means anything to a reader. The pages don't name the site instead,
 * because anyone can choose that as their display name.
 */
const isImported = ({ authorId }: Question) => authorId === SYSTEM_ACCOUNT_ID;

/** For reviewers. The time comes first for an import, so no display name can look like one. */
function askedBy(ctx: RenderContext, question: Question): RawHtml {
  const time = html`<time datetime="${question.createdAt}" data-relative>${formatDateTime(question.createdAt, ctx.config)}</time>`;
  return isImported(question)
    ? html`${time}, ${FROM_IMPORT}`
    : html`${question.authorName}, ${time}`;
}

const FROM_IMPORT = 'imported from a list';

/** Questions with their state, for their author and for moderators. */
function stateList(
  ctx: AppContext,
  questions: readonly Question[],
  list: { href: (id: string) => string; empty: string; isForModerators?: boolean },
): RawHtml {
  if (!questions.length) return html`<p class="empty">${list.empty}</p>`;
  return html`<ol class="recent-list question-list">${questions.map(
    (question) => html`<li><a href="${list.href(question.id)}">${question.text}</a>
<p>${statusBadge(question)}</p>
<span class="recent-meta">About “${question.pageTitle}”</span>
<span class="recent-meta">${list.isForModerators ? askedBy(ctx, question) : html`<time datetime="${question.createdAt}" data-relative>${formatDateTime(question.createdAt, ctx.config)}</time>`}</span></li>`,
  )}</ol>`;
}
