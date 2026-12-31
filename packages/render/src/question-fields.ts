import type { Question } from '@local-gazetteer/core';
import { NEW_TAB_WORDS } from '@local-gazetteer/core';
import type { AppContext } from './app-layout.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { moderatedQuestionPath } from './question-pages.js';
import { forQuestion, questionKind } from './question-section.js';

/** The part of the editor for the questions that an edit can answer (decision 0027). */

/** The names of the boxes start with this, and the id of the question follows. */
export const ANSWERS_PREFIX = 'answers_';

export interface EditorQuestions {
  /** The open questions about the page, newest first. Null if they could not be read. */
  open: readonly Question[] | null;
  /** The ids of the questions that the author ticked. Some may not be open any more. */
  ticked: readonly string[];
}

/** With more questions than this, the ones that nobody ticked fold away. */
const MOST_SHOWN = 3;

/**
 * A box for each open question. The ticked ones come first and always show, because the author came
 * from one of them or chose it.
 */
export function questionFields(ctx: AppContext, { open, ticked }: EditorQuestions): RawHtml | '' {
  const known = open ?? [];
  const isTicked = ({ id }: Question) => ticked.includes(id);
  const gone = ticked.filter((id) => !known.some((question) => question.id === id));
  // The form keeps the ticks that it cannot show. The server leaves out what is not open.
  const kept = html`${gone.map((id) => html`<input type="hidden" name="${ANSWERS_PREFIX}${id}" value="1">\n`)}`;
  const notice =
    open && gone.length
      ? html`<p class="hint">A question that you ticked isn’t open any more. You can still publish your edit.</p>\n`
      : '';
  if (!known.length) return html`${kept}${notice}`;
  const box = (question: Question) => html`<li>
<label class="check"><input type="checkbox" name="${ANSWERS_PREFIX}${question.id}" value="1"${isTicked(question) ? html` checked` : ''}> <span>${question.text}</span></label>
<p class="hint">${questionKind(question)}${ctx.account?.canReview ? html` <a href="${moderatedQuestionPath(question.id)}" target="_blank">Close this question without an answer${forQuestion(question)} ${NEW_TAB_WORDS}</a>` : ''}</p>
</li>`;
  const list = (questions: readonly Question[]) =>
    html`<ul class="question-boxes">${questions.map(box)}</ul>\n`;
  const sorted = [...known.filter(isTicked), ...known.filter((question) => !isTicked(question))];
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
