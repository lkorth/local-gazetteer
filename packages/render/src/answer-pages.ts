import type {
  Answer,
  AnswerAction,
  AnswerChange,
  AnswerStep,
  AnswerToQuestion,
  Question,
} from '@local-gazetteer/core';
import {
  MAX_ANSWER_LENGTH,
  isPublicAnswer,
  isPublicQuestion,
  questionPath,
  routesFor,
} from '@local-gazetteer/core';
import type { AppContext } from './app-layout.js';
import {
  REASON_PROBLEMS,
  appLayout,
  csrfField,
  errorList,
  fieldState,
  tieProblems,
} from './app-layout.js';
import type { RenderContext } from './context.js';
import { formatDateTime } from './context.js';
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
import { licenseLink } from './links.js';
import { ANSWERS_ADMIN_PATH, moderatedQuestionPath } from './moderation-menu.js';
import { ACCOUNT_PATH } from './paths.js';
import {
  NEW_ANSWER_PATH,
  OWN_ANSWERS_PATH,
  answerFormPath,
  editToAnswerPath,
} from './question-section.js';

/** The pages of the answers in plain words: for the author and for moderators (decision 0027). */

export const ownAnswerPath = (id: string) => `${OWN_ANSWERS_PATH}/${id}`;
/** Where the author takes an answer back. */
export const withdrawAnswerPath = (id: string) => `${ownAnswerPath(id)}/withdraw`;
/** The page where people decide about an answer. */
export const moderatedAnswerPath = (id: string) => `${ANSWERS_ADMIN_PATH}/${id}`;

// The text itself

/** The words of an answer. An empty line starts a paragraph, and nothing else is markup. */
export const answerText = ({ text }: Pick<Answer, 'text'>): RawHtml =>
  html`<div class="answer-text">${text
    .split('\n\n')
    .map(
      (paragraph) =>
        html`<p>${paragraph.split('\n').map((line, i) => html`${i ? html`<br>` : ''}${line}`)}</p>`,
    )}</div>`;

const answeredBy = (ctx: RenderContext, { authorName, createdAt }: Answer) =>
  html`<p class="recent-meta">${authorName}, <time datetime="${createdAt}" data-relative>${formatDateTime(createdAt, ctx.config)}</time></p>`;

/** The answers below a question. `more` adds something to each one. */
export function answersBelow(
  ctx: RenderContext,
  answers: readonly Answer[],
  more: (answer: Answer) => RawHtml | '' = () => '',
): RawHtml | '' {
  if (!answers.length) return '';
  return html`<section>
<h2>${answers.length === 1 ? 'Answer' : 'Answers'}</h2>
<ol class="answer-list">${answers.map((a) => html`<li>${answerText(a)}\n${answeredBy(ctx, a)}${more(a)}</li>`)}</ol>
</section>
`;
}

// Writing one

export interface AnswerFormView {
  question: Pick<Question, 'id' | 'pageSlug' | 'pageTitle' | 'text'>;
  /** What someone typed, after a problem. */
  text?: string;
  errors?: readonly string[];
}

/** The field that each problem is about. The words come from `checkAnswer` in core. */
const ANSWER_PROBLEMS = { 'a-text': /^Write your answer\.|^Your answer is too long\. / };

export function renderAnswerForm(ctx: AppContext, view: AnswerFormView): string {
  const { question } = view;
  const title = `Answer a question about “${question.pageTitle}”`;
  const problems = tieProblems(view.errors ?? [], ANSWER_PROBLEMS);
  const license = licenseLink(ctx);
  const form = html`<form class="form" method="post" action="${NEW_ANSWER_PATH}">
${csrfField(ctx)}
<input type="hidden" name="question" value="${question.id}">
<div class="field">
<label for="a-text">Your answer</label>
<p class="hint" id="a-text-hint">Leave out private details about living people. You can’t change the answer later, but you can withdraw it and write another one.</p>
<textarea id="a-text" name="text" rows="6" required maxlength="${MAX_ANSWER_LENGTH}"${fieldState(problems, 'a-text', 'a-text-hint')}>
${view.text ?? ''}</textarea>
</div>
<p class="hint">Everyone can read your answer, with your name.${license ? html` By posting it, you agree to release it under ${license}.` : ''}</p>
<div class="form-actions"><button class="button-primary" type="submit">Post your answer</button> <a href="${questionPath(question.id)}">Cancel</a></div>
</form>`;
  const body = html`<p class="breadcrumb"><a href="${questionPath(question.id)}">Back to the question</a></p>
<h1>${title}</h1>
${errorList(problems, form)}
<p class="page-summary question-text">${question.text}</p>
<p>Write what you know, and an editor can add it to the page. Or <a href="${editToAnswerPath(question)}">answer by editing the page</a> yourself.</p>
${form}`;
  return appLayout(ctx, { title, path: NEW_ANSWER_PATH, body });
}

// For the author

export interface AnswerPagesView {
  /** One page of the answers, newest first. */
  answers: readonly AnswerToQuestion[];
  page: number;
  hasNext: boolean;
}

export function renderOwnAnswers(ctx: AppContext, view: AnswerPagesView): string {
  const title = 'Your answers';
  const body = html`<p class="breadcrumb"><a href="${ACCOUNT_PATH}">Your account</a></p>
<h1>${title}${view.page > 1 ? `, page ${view.page}` : ''}</h1>
${ownAnswerList(ctx, view.answers)}
${pageLinks((n) => (n > 1 ? `${OWN_ANSWERS_PATH}?page=${n}` : OWN_ANSWERS_PATH), view, 'answers')}`;
  return appLayout(ctx, { title, path: OWN_ANSWERS_PATH, body });
}

/** The answers of the visitor with their state. The account page shows the latest ones. */
export function ownAnswerList(ctx: AppContext, answers: readonly AnswerToQuestion[]): RawHtml {
  if (!answers.length) return html`<p class="empty">You haven’t answered any questions yet.</p>`;
  return html`<ol class="recent-list question-list">${answers.map(
    (answer) => html`<li><a href="${ownAnswerPath(answer.id)}">${shortText(answer.text)}</a>
<p>${statusBadge(answer)}</p>
<span class="recent-meta">${isPublicQuestion(answer.question) ? `Answer to “${answer.question.text}”` : 'Answer to a question that was removed later'}</span>
<span class="recent-meta"><time datetime="${answer.createdAt}" data-relative>${formatDateTime(answer.createdAt, ctx.config)}</time></span></li>`,
  )}</ol>`;
}

/** What became of an answer, for the person who wrote it. */
function statusForAuthor(answer: AnswerToQuestion): string {
  switch (answer.status) {
    case 'waiting':
      return isPublicQuestion(answer.question)
        ? 'Your answer is waiting for review. Until someone approves it, only you and the reviewers can see it.'
        : 'The question isn’t on the site anymore, so nobody reviews your answer right now.';
    case 'published':
      return isPublicQuestion(answer.question)
        ? 'Everyone can see your answer below the question.'
        : 'The question isn’t on the site anymore, so readers can’t see your answer.';
    case 'rejected':
      return 'A reviewer decided not to publish your answer.';
    case 'hidden':
      return 'A moderator took your answer off the site.';
    case 'withdrawn':
      return 'You withdrew this answer, so readers can’t see it.';
  }
}

/** An answer as its author sees it, for example right after sending it. */
export function renderOwnAnswer(
  ctx: AppContext,
  answer: AnswerToQuestion,
  errors: readonly string[] = [],
): string {
  const title = 'Your answer';
  const { question } = answer;
  const problems = tieProblems(errors, {});
  const canWithdraw = answer.status === 'waiting' || answer.status === 'published';
  const form = html`<section>
<h2>Withdraw this answer</h2>
<p>${isPublicAnswer(answer, question) ? 'Readers won’t see it anymore. ' : ''}You can’t undo this${question.status === 'open' ? ', but you can always write another answer' : ''}.</p>
<form class="form" method="post" action="${withdrawAnswerPath(answer.id)}">
${csrfField(ctx)}
<div class="form-actions"><button type="submit">Withdraw this answer</button></div>
</form>
</section>
`;
  // A question that was hidden shows nowhere, also not to someone who answered it.
  const isPublic = isPublicQuestion(question);
  const body = html`<p class="breadcrumb"><a href="${OWN_ANSWERS_PATH}">Your answers</a></p>
<h1>${title}</h1>
${errorList(problems, form)}
${isPublic ? html`<p class="question-text">To the question “${question.text}”</p>\n` : ''}${answerText(answer)}
<p>${statusBadge(answer)}</p>
<p>${statusForAuthor(answer)}</p>
${isPublic ? html`<p class="editor-links"><a href="${questionPath(question.id)}">Go to the question</a>${question.status === 'open' ? html` <a href="${answerFormPath(question)}">Write another answer</a>` : ''}</p>\n` : ''}${canWithdraw ? form : ''}`;
  return appLayout(ctx, { title, path: ownAnswerPath(answer.id), body });
}

// For reviewers and moderators

/** The answers in the review queue. */
export function waitingAnswers(ctx: AppContext, answers: readonly AnswerToQuestion[]): RawHtml {
  return html`<p>Reject spam, and answers that share private details about living people. An answer can be wrong, and an editor checks it before adding it to the page.</p>
<ol class="review-list">${answers.map(
    (answer) => html`<li class="review-item">
<h3><a href="${moderatedAnswerPath(answer.id)}">Answer to “${answer.question.text}”</a></h3>
<p>About <a href="${pathOf(ctx, answer.question.pageSlug)}">${answer.question.pageTitle}</a></p>
${answerText(answer)}
${answeredBy(ctx, answer)}
${reviewForm(ctx, { path: moderatedAnswerPath(answer.id), version: answer.version, name: 'this answer', hiddenName: shortText(answer.text) })}
</li>`,
  )}</ol>`;
}

/** Below each answer on the page where people decide about its question. */
export const answerState = (answer: Answer): RawHtml =>
  html`<p>${statusBadge(answer)}</p>
<p><a href="${moderatedAnswerPath(answer.id)}">${answer.status === 'waiting' ? 'Review' : 'Moderate'} this answer<span class="visually-hidden"> (${shortText(answer.text)})</span></a></p>`;

/** A decision that did not go through, shown again. */
export interface SentAnswerDecision {
  action: AnswerAction;
  reason: string;
  errors: readonly string[];
}

export interface ModeratedAnswerView {
  answer: AnswerToQuestion;
  /** What the visitor may do with the answer now. */
  actions: readonly AnswerAction[];
  /** The decisions so far, newest first. */
  changes: readonly AnswerChange[];
  sent?: SentAnswerDecision;
}

const STATUS_FOR_MODERATORS: Record<Answer['status'], string> = {
  waiting: 'This answer is waiting for review. Readers can’t see it.',
  published: 'Everyone can see this answer below its question.',
  rejected: 'This answer was rejected. Readers never saw it.',
  hidden: 'This answer is hidden. Readers can’t see it.',
  withdrawn: 'The person who wrote this answer withdrew it. Readers can’t see it.',
};

export function renderModeratedAnswer(ctx: AppContext, view: ModeratedAnswerView): string {
  const { answer, actions, changes, sent } = view;
  const { question } = answer;
  const title = `Answer to a question about “${question.pageTitle}”`;
  const problems = tieProblems(sent?.errors ?? [], {
    [reasonId(sent?.action ?? '')]: REASON_PROBLEMS,
  });
  const path = moderatedAnswerPath(answer.id);
  const forms = html`${actions.includes('approve') ? reviewForm(ctx, { path, version: answer.version, name: 'this answer' }) : ''}${(
    ['hide', 'show'] as const
  )
    .filter((action) => actions.includes(action))
    .map((action) =>
      decisionForm(ctx, {
        path,
        action,
        ...DECISIONS[action],
        version: String(answer.version),
        reason: { value: sent?.action === action ? sent.reason : '', problems },
      }),
    )}`;
  const body = html`<p class="breadcrumb"><a href="${moderatedQuestionPath(question.id)}">Back to the question</a></p>
<h1>${title}</h1>
${errorList(problems, forms)}
<p class="question-text">To the question “${question.text}”</p>
${answerText(answer)}
${answeredBy(ctx, answer)}
<p>${statusBadge(answer)}</p>
<p>${
    answer.status === 'published' && !isPublicQuestion(question)
      ? 'Readers can’t see this answer, because they can’t see its question.'
      : STATUS_FOR_MODERATORS[answer.status]
  }${isPublicAnswer(answer, question) ? html` <a href="${questionPath(question.id)}">Go to the public page of the question</a>` : ''}</p>
${forms}
${pastChanges(ctx, changes, DONE)}`;
  return appLayout(ctx, { title, path, body });
}

const DONE: Record<AnswerStep, string> = {
  approve: 'approved the answer',
  reject: 'rejected the answer',
  hide: 'hid the answer',
  show: 'showed the answer again',
  withdraw: 'wrote the answer, and withdrew it',
};

const DECISIONS: Record<AnswerAction, { title: string; about: string }> = {
  approve: {
    title: 'Approve this answer',
    about: 'Everyone will be able to see it below its question.',
  },
  reject: { title: 'Reject this answer', about: 'Readers won’t see it.' },
  hide: {
    title: 'Hide this answer',
    about: 'Readers won’t see it anymore. A moderator can show it again.',
  },
  show: {
    title: 'Show this answer',
    about: 'Everyone who can see the question will be able to see it.',
  },
};

/** For someone who is signed out: the decision they sent, with nothing about the answer. */
export function renderUnsavedAnswerDecision(
  ctx: AppContext,
  view: SentAnswerDecision & { id: string; version: string },
): string {
  const title = 'Your decision isn’t saved';
  const { action } = view;
  const problems = tieProblems(view.errors, {});
  const needsReason = action === 'hide' || action === 'show';
  const form = decisionForm(ctx, {
    path: moderatedAnswerPath(view.id),
    action,
    ...DECISIONS[action],
    version: view.version,
    ...(needsReason && { reason: { value: view.reason, problems } }),
  });
  const body = html`<h1>${title}</h1>
${errorList(problems, form)}
${form}`;
  return appLayout(ctx, { title, path: moderatedAnswerPath(view.id), body });
}

// Shared parts

const pathOf = ({ config }: RenderContext, slug: string) => routesFor(config).pagePath(slug);

const STATUS_LABELS: Record<Answer['status'], string> = {
  waiting: 'Waiting for review',
  published: 'Published',
  rejected: 'Rejected',
  hidden: 'Hidden',
  withdrawn: 'Withdrawn',
};

const statusBadge = ({ status }: Pick<Answer, 'status'>): RawHtml =>
  html`<span class="badge badge--${status}">${STATUS_LABELS[status]}</span>`;
