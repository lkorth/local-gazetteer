import type { Answer, Question } from '@local-gazetteer/core';
import { NEW_TAB_WORDS, needsEdit } from '@local-gazetteer/core';
import { answerText } from './answer-pages.js';
import type { AppContext } from './app-layout.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { moderatedQuestionPath } from './moderation-menu.js';
import { forQuestion, needsEditBadge, questionKind } from './question-section.js';

/** The part of the editor for the questions that an edit can answer (decision 0027). */

/** The names of the boxes start with this, and the id of the question follows. */
export const ANSWERS_PREFIX = 'answers_';

export interface EditorQuestions {
  /** The open questions about the page, newest first. Null if they could not be read. */
  open: readonly Question[] | null;
  /** What people answered in plain words, by the id of the question. */
  answers?: ReadonlyMap<string, readonly Answer[]>;
  /** The ids of the questions that the author ticked. Some may not be open anymore. */
  ticked: readonly string[];
}

/** With more questions than this, the others fold away. Ticked ones never do. */
const MOST_SHOWN = 3;

/**
 * A box for each open question. The ticked ones come first and always show, because the author came
 * from one of them or chose it. Those with an answer in plain words come next, each with its answers,
 * so that nobody has to copy them from another page.
 */
export function questionFields(
  ctx: AppContext,
  { open, answers, ticked }: EditorQuestions,
): RawHtml | '' {
  const known = open ?? [];
  const isTicked = ({ id }: Question) => ticked.includes(id);
  const gone = ticked.filter((id) => !known.some((question) => question.id === id));
  // The form keeps the ticks that it cannot show. The server leaves out what is not open.
  const kept = html`${gone.map((id) => html`<input type="hidden" name="${ANSWERS_PREFIX}${id}" value="1">\n`)}`;
  const notice =
    open && gone.length
      ? html`<p class="hint">A question that you ticked isn’t open anymore. You can still publish your edit.</p>\n`
      : '';
  if (!known.length) return html`${kept}${notice}`;
  const box = (question: Question) => html`<li>
<label class="check"><input type="checkbox" name="${ANSWERS_PREFIX}${question.id}" value="1"${isTicked(question) ? html` checked` : ''}> <span>${question.text}</span></label>
<p class="hint">${questionKind(question)}${ctx.account?.canReview ? html` <a href="${moderatedQuestionPath(question.id)}" target="_blank">Close this question without an edit${forQuestion(question)} ${NEW_TAB_WORDS}</a>` : ''}</p>
${
  needsEdit(question)
    ? html`<p class="question-flag">${needsEditBadge}</p>
`
    : ''
}${answersTo(question)}</li>`;
  const answersTo = ({ id }: Question) => {
    const written = answers?.get(id) ?? [];
    return written.length
      ? html`<ul class="question-answers" aria-label="Answers">${written.map((answer) => html`<li>${answerText(answer)}\n<p class="hint">${answer.authorName}</p></li>`)}</ul>\n`
      : '';
  };
  const list = (questions: readonly Question[]) =>
    html`<ul class="question-boxes">${questions.map(box)}</ul>\n`;
  const rank = (question: Question) => (isTicked(question) ? 0 : needsEdit(question) ? 1 : 2);
  // A sort keeps the order of equals, so the newest question of each kind comes first.
  const sorted = [...known].sort((a, b) => rank(a) - rank(b));
  const shown = Math.max(known.filter(isTicked).length, MOST_SHOWN);
  const [first, others] = [sorted.slice(0, shown), sorted.slice(shown)];
  return html`${kept}<fieldset class="editor-questions">
<legend>Open questions about this page</legend>
<p class="hint">Tick a question if your edit answers it. It closes when your edit is published.</p>
${notice}${list(first)}${
    others.length
      ? html`<details>
<summary>${others.length === 1 ? 'One more question' : `${others.length} more questions`}</summary>
${list(others)}</details>
`
      : ''
  }</fieldset>
`;
}
