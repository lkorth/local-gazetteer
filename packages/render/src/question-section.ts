import type { PageRecord, Question, QuestionType } from '@local-gazetteer/core';
import { QUESTIONS_PATH, needsEdit, questionPath } from '@local-gazetteer/core';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { ACCOUNT_PATH } from './paths.js';

/** The open questions at the end of a wiki page, and what every page about questions shares. */

/** The questions of the visitor. The page of each one is below it. */
export const OWN_QUESTIONS_PATH = `${ACCOUNT_PATH}/questions`;
export const NEW_QUESTION_PATH = `${OWN_QUESTIONS_PATH}/new`;

/** The form for a question about the page with this storage slug. */
export const askPath = (slug: string) => `${NEW_QUESTION_PATH}?page=${encodeURIComponent(slug)}`;

/** The answers in plain words of the visitor. The page of each one is below it. */
export const OWN_ANSWERS_PATH = `${ACCOUNT_PATH}/answers`;
export const NEW_ANSWER_PATH = `${OWN_ANSWERS_PATH}/new`;

/** The form for an answer in plain words. */
export const answerFormPath = ({ id }: Pick<Question, 'id'>) => `${NEW_ANSWER_PATH}?question=${id}`;

/** The editor of the question's page, with the question ticked. */
export const editToAnswerPath = ({ pageSlug, id }: Pick<Question, 'pageSlug' | 'id'>) =>
  `/edit/${pageSlug}?question=${id}`;

/** The questions that `needsEdit` is true for: the work list of the editors. */
export const ANSWERED_QUESTIONS_PATH = `${QUESTIONS_PATH}?show=answered`;
/** The list of work for editors: the answered questions whose pages need an edit. */
export const ANSWERS_TO_ADD_TITLE = 'Answers to add';
export const NEEDS_EDIT_LABEL = 'Answered, page needs an edit';

/** The open questions about one page. */
export const questionsAboutPath = (slug: string) =>
  `${QUESTIONS_PATH}?about=${encodeURIComponent(slug)}`;

export const QUESTION_TYPE_LABELS: Readonly<Record<QuestionType, string>> = {
  missing: 'Something is missing',
  source: 'Needs a source',
  wrong: 'Looks wrong',
  memories: 'Memories or photos wanted',
};

/** For the accessible name of a link or a button that comes once for each question of a list. */
export const forQuestion = ({ text }: Pick<Question, 'text'>): RawHtml =>
  html`<span class="visually-hidden"> (${text})</span>`;

/** What a question is about, for example "Needs a source · Section “History”". */
export const questionKind = ({ type, section }: Pick<Question, 'type' | 'section'>): string =>
  [QUESTION_TYPE_LABELS[type], section !== null && `Section “${section}”`]
    .filter(Boolean)
    .join(' · ');

export const needsEditBadge = html`<span class="badge badge--waiting">${NEEDS_EDIT_LABEL}</span>`;

/** What a wiki page shows of its questions. */
export interface PageQuestions {
  /** The newest open questions. */
  questions: readonly Question[];
  /** How many open questions the page has. */
  total: number;
}

/**
 * The newest open questions of a page. Empty for a page without any. An answer shows only that it's
 * there, so a new name of its author makes no page stale. Each question has one link. Its own page
 * and the form for an answer offer to edit the page.
 */
export function openQuestions(
  page: Pick<PageRecord, 'slug'>,
  { questions, total }: PageQuestions,
): RawHtml | '' {
  if (!questions.length) return '';
  return html`<section class="page-questions">
<h2>Open questions</h2>
<ul class="recent-list question-list">${questions.map(
    (question) => html`<li><a href="${questionPath(question.id)}">${question.text}</a>
<span class="recent-meta">${questionKind(question)}</span>
${
  needsEdit(question)
    ? html`<p>${needsEditBadge}</p>
<p><a href="${questionPath(question.id)}">Read the ${question.answerCount === 1 ? 'answer' : 'answers'}${forQuestion(question)}</a></p>`
    : html`<p><a href="${answerFormPath(question)}">Answer this question${forQuestion(question)}</a></p>`
}</li>`,
  )}</ul>
<p class="editor-links">${total > questions.length ? html`<a href="${questionsAboutPath(page.slug)}">All ${total} open questions about this page</a> ` : ''}<a href="${askPath(page.slug)}">Ask a question about this page</a></p>
</section>
`;
}
