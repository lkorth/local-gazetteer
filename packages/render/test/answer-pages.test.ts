import type { Answer, Question } from '@local-gazetteer/core';
import {
  ANSWER_STATUSES,
  EMPTY_PAGE_FORM,
  QUESTION_STATUSES,
  answerActions,
  questionActions,
} from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import type { AppContext, EditorView, VocabularyContext } from '../src/index.js';
import {
  questionListPath,
  renderAccount,
  renderAnswerForm,
  renderEditor,
  renderModeratedAnswer,
  renderModeratedQuestion,
  renderOwnAnswer,
  renderOwnAnswers,
  renderOwnQuestion,
  renderPage,
  renderQuestion,
  renderQuestions,
  renderReviewQueue,
} from '../src/index.js';
import { answer, ctx as readingCtx, diner, ownAccount, question } from './fixtures.js';

const ctx: AppContext & VocabularyContext = {
  ...readingCtx,
  account: { displayName: 'Dot', canReview: false },
  csrfToken: 'token-1',
};

const answered: Question = { ...question, answerCount: 1 };
const edit = { revisionId: 'rev-9', authorName: 'Ann', at: '2026-04-01T12:00:00.000Z' };
const id = (n: number) => String(n).repeat(32);
const FLAG = 'Answered, page needs an edit</span>';

/** The answer as a template has to write it: with its lines and paragraphs, and without markup. */
const WRITTEN = '<p>It is &lt;b&gt;slow&lt;/b&gt; &amp; *old*.<br>Ask Ann.</p><p>She knows.</p>';

const editor = (questions: NonNullable<EditorView['questions']>): string =>
  renderEditor(ctx, {
    slug: 'luckys-diner',
    pagePath: '/luckys-diner',
    currentTitle: "Lucky's Diner",
    vocabulary: readingCtx.vocabulary,
    fields: EMPTY_PAGE_FORM,
    baseRevisionId: 'rev-1',
    editSummary: '',
    errors: [],
    takesPhotos: false,
    questions,
  });

const wikiPage = (questions: Question[]) =>
  renderPage(ctx, {
    page: diner,
    bodyHtml: '',
    hasText: false,
    backlinks: [],
    questions: { questions, total: questions.length },
  });

const forModerators = (item: Question, answers: Answer[] = []) =>
  renderModeratedQuestion(ctx, {
    question: item,
    actions: questionActions('trusted', item),
    answers,
    edits: [],
    changes: [],
  });

describe('the text of an answer', () => {
  it('has its paragraphs and lines, and is escaped, on every page that shows it', () => {
    const pages = {
      question: renderQuestion(ctx, answered, { answers: [answer], edits: [] }),
      asker: renderOwnQuestion(ctx, answered, { answers: [answer], edits: [] }),
      own: renderOwnAnswer(ctx, answer),
      queue: renderReviewQueue(ctx, [], [], [], [answer]),
      moderated: renderModeratedAnswer(ctx, { answer, actions: [], changes: [] }),
      moderatedQuestion: forModerators(answered, [answer]),
      editor: editor({ open: [answered], answers: new Map([[question.id, [answer]]]), ticked: [] }),
    };
    for (const [name, out] of Object.entries(pages)) {
      expect(out, name).toContain(WRITTEN);
      expect(out, name).not.toContain('<b>slow');
    }
    const lists = [
      renderAccount(ctx, { ...ownAccount, answers: [answer] }),
      renderOwnAnswers(ctx, { answers: [answer], page: 1, hasNext: false }),
    ];
    for (const out of lists)
      expect(out).toContain('It is &lt;b&gt;slow&lt;/b&gt; &amp; *old*. Ask Ann. She knows.</a>');
  });
});

describe('a question with an answer', () => {
  it('shows on its page only that there is an answer', () => {
    const out = wikiPage([answered, { ...question, id: id(1) }]);
    expect(out.split(FLAG)).toHaveLength(2);
    expect(out).toMatch(/href="\/questions\/\w+">Read the answer</);
    // Its own page offers to edit this one.
    expect(out).not.toContain('/edit/luckys-diner?question');
    expect(wikiPage([{ ...answered, answerCount: 2 }])).toMatch(/">Read the answers</);
    expect(out).toContain(
      `href="/account/answers/new?question=${id(1)}">Answer this question<span class="visually-hidden"> (`,
    );
    expect(out).not.toContain('Sam');
  });

  it('has the flag on its page only with the answers that are there', () => {
    // The count of the question can be older or newer than the list of its answers.
    const stale = renderQuestion(
      ctx,
      { ...question, answerCount: 0 },
      { answers: [answer], edits: [] },
    );
    expect(stale).toContain(FLAG);
    expect(renderQuestion(ctx, answered, { answers: [], edits: [] })).not.toContain(FLAG);
  });

  it('has the flag in the list, and a filter for it', () => {
    const view = { questions: [answered], page: 2, hasNext: true };
    const out = renderQuestions(ctx, { ...view, filter: { needsEdit: true, type: 'source' } });
    expect(out).toContain(FLAG);
    expect(out).toContain('<option value="answered" selected>');
    expect(out).toContain('href="/questions?type=source&amp;show=answered&amp;page=3"');
    expect(out).toContain('content="noindex"');
    expect(renderQuestions(ctx, { ...view, questions: [question], filter: {} })).not.toContain(
      FLAG,
    );
    expect(questionListPath({ needsEdit: true }, { about: 'diner' })).toBe(
      '/questions?about=diner',
    );
  });

  it('has its answers with the names of their authors, and first asks for an edit', () => {
    const out = renderQuestion(ctx, answered, { answers: [answer], edits: [] });
    expect(out).toContain('<h2>Answer</h2>');
    expect(out).toContain('Sam, <time');
    expect(out).toContain(FLAG);
    expect(out).toMatch(/button-primary" href="\/edit\/[^"]+">Add the answer to the page</);
    expect(out).toMatch(/button-secondary" href="\/account\/answers\/new[^"]+">Write another/);
    const open = renderQuestion(ctx, question, { answers: [], edits: [] });
    expect(open).toMatch(/button-primary" href="\/account\/answers\/new[^"]+">Answer this/);
  });

  it('says why it is closed in words that fit its answers', () => {
    const page = (closedAs: Question['closedAs'], replies: { answers?: Answer[]; edits?: [] }) =>
      renderQuestion(
        ctx,
        { ...question, status: 'closed', closedAs },
        { answers: [], edits: [], ...replies },
      );
    const isIndexed = (out: string) => !out.includes('content="noindex"');
    const enough = page('answered', { answers: [answer] });
    expect(enough).toContain('because it has an answer and the page needs no edit.');
    expect(enough).not.toContain('/account/answers/new');
    expect(isIndexed(enough)).toBe(true);
    // The answer was hidden or withdrawn after an editor closed the question.
    const removed = page('answered', {});
    expect(removed).toContain('Its answer was removed later.');
    expect(isIndexed(removed)).toBe(false);
    expect(page('unanswerable', {})).toContain('because nobody could answer it');
    expect(page('unanswerable', { answers: [answer] })).not.toContain('nobody could answer it');
    const edited = renderQuestion(
      ctx,
      { ...question, status: 'closed', closedAs: 'answered' },
      { answers: [answer], edits: [edit] },
    );
    expect(edited).not.toContain('This question is closed');
  });

  it('can be closed as answered, but not as one that nobody can answer', () => {
    const actions = (item: Question) =>
      [...forModerators(item).matchAll(/name="action" value="([\w-]+)"/g)].map(([, a]) => a);
    expect(actions(answered)).toEqual(['close-answered', 'close-duplicate']);
    expect(actions(question)).toEqual(['close-duplicate', 'close-unanswerable']);
  });
});

describe('the answers in the editor', () => {
  it('are next to the box of their question, which comes before the ones without', () => {
    const open = [1, 2, 3, 4].map((n) => ({
      ...question,
      id: id(n),
      answerCount: n === 4 ? 1 : 0,
    }));
    const out = editor({
      open,
      answers: new Map([[id(4), [answer]]]),
      ticked: [id(2)],
    });
    const at = (n: number) => out.indexOf(`name="answers_${id(n)}"`);
    expect([2, 4, 1, 3].map(at)).toEqual([2, 4, 1, 3].map(at).sort((a, b) => a - b));
    const own = out.slice(at(4), at(1));
    expect(own).toContain(FLAG);
    expect(own).toContain(WRITTEN);
    expect(own).toContain('<p class="hint">Sam</p>');
    expect(out.split(WRITTEN)).toHaveLength(2);
  });
});

describe('the form for an answer', () => {
  it('has the question and what was typed, also after a problem', () => {
    const out = renderAnswerForm(ctx, { question, text: '\nAnn</textarea>', errors: ['No.'] });
    expect(out).toContain('\n\nAnn&lt;/textarea&gt;</textarea>');
    expect(out).toContain(`name="question" value="${question.id}"`);
    expect(out).toContain('Is the &lt;b&gt;clock');
    expect(out).toContain(`href="/edit/luckys-diner?question=${question.id}"`);
  });
});

describe('an answer for its author', () => {
  it('says what became of it, and can be withdrawn while readers see it or it waits', () => {
    const words = {
      waiting: 'Your answer is waiting for review.',
      published: 'Everyone can see your answer below the question.',
      rejected: 'A reviewer decided not to publish your answer.',
      hidden: 'A moderator took your answer off the site.',
      withdrawn: 'You withdrew this answer, so readers can’t see it.',
    };
    for (const status of ANSWER_STATUSES) {
      const out = renderOwnAnswer(ctx, { ...answer, status });
      expect(out, status).toContain(words[status]);
      const canWithdraw = status === 'waiting' || status === 'published';
      expect(out.includes('/withdraw"'), status).toBe(canWithdraw);
    }
  });

  it('has nothing of a question that is not public', () => {
    for (const status of QUESTION_STATUSES) {
      const own = { ...answer, question: { ...question, status } };
      const isPublic = status === 'open' || status === 'closed';
      const pages = [
        renderOwnAnswer(ctx, own),
        renderOwnAnswers(ctx, { answers: [own], page: 1, hasNext: false }),
        renderAccount(ctx, { ...ownAccount, answers: [own] }),
      ];
      for (const out of pages) expect(out.includes('clock'), status).toBe(isPublic);
    }
  });
});

describe('an answer for reviewers', () => {
  it('has a form for each decision that the role allows', () => {
    for (const status of ANSWER_STATUSES)
      for (const level of ['trusted', 'moderator'] as const) {
        const actions = answerActions(level, status);
        const out = renderModeratedAnswer(ctx, {
          answer: { ...answer, status },
          actions,
          changes: [],
        });
        expect([...out.matchAll(/name="action" value="(\w+)"/g)].map(([, a]) => a)).toEqual(
          actions,
        );
      }
  });

  it('has buttons in the queue that name the answer', () => {
    const out = renderReviewQueue(ctx, [], [], [], [{ ...answer, status: 'waiting' }]);
    expect(out).toContain('<h2>Answers</h2>');
    expect(out).toContain('>Approve<span class="visually-hidden"> this answer (It is &lt;b&gt;');
    expect(out).not.toContain('Nothing is waiting');
  });

  it('says that nobody sees a published answer to a hidden question', () => {
    const hidden = { ...answer, question: { ...question, status: 'hidden' as const } };
    const out = renderModeratedAnswer(ctx, { answer: hidden, actions: [], changes: [] });
    expect(out).toContain('because they can’t see its question');
    expect(out).not.toContain('href="/questions/');
  });
});
