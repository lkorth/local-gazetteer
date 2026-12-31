import { describe, expect, it } from 'vitest';
import type { QuestionFormFields, QuestionStatus, QuestionStep } from '../src/index.js';
import {
  MAX_QUESTION_LENGTH,
  QUESTION_STATUSES,
  TRUST_LEVELS,
  canDecideFrom,
  canModerateQuestions,
  canReviewQuestion,
  checkQuestionAction,
  checkQuestionForm,
  decideQuestionStatus,
  isPublicQuestion,
  isQuestionAction,
  isQuestionId,
  mayDecideQuestion,
  questionActions,
  questionAfter,
  questionPath,
} from '../src/index.js';
import { testConfig } from '../src/testing/index.js';

const id = '0123456789abcdef'.repeat(2);

describe('the address of a question', () => {
  it('holds a random id and nothing else', () => {
    expect(questionPath(id)).toBe(`/questions/${id}`);
    expect(isQuestionId(id)).toBe(true);
    for (const wrong of ['', '1', id.slice(1), `${id}0`, id.toUpperCase(), `${id.slice(1)}g`])
      expect(isQuestionId(wrong), wrong).toBe(false);
  });
});

describe('the form for a question', () => {
  const check = (fields: Partial<QuestionFormFields>) =>
    checkQuestionForm({ text: 'Who built it?', type: 'missing', section: '', ...fields }, [
      'History',
    ]);
  const errors = (fields: Partial<QuestionFormFields>) => {
    const result = check(fields);
    return result.ok ? [] : result.errors;
  };

  it('gives a question on one line, about the page or a section', () => {
    expect(check({ text: '  Who\r\n built   it? ' })).toEqual({
      ok: true,
      details: { text: 'Who built it?', type: 'missing', section: null },
    });
    expect(check({ section: 'History' })).toMatchObject({ details: { section: 'History' } });
  });

  it('keeps Markdown and HTML as they were typed', () => {
    const text = '**Is** <b>this</b> [right](https://a.example)?';
    expect(check({ text })).toMatchObject({ details: { text } });
  });

  it('names every problem in a full sentence', () => {
    expect(errors({ text: ' \n ', type: '' })).toEqual([
      'Write your question.',
      'Choose what your question is about.',
    ]);
    expect(errors({ type: 'toString' })).toEqual(['Choose what your question is about.']);
    expect(errors({ text: 'x'.repeat(MAX_QUESTION_LENGTH) })).toEqual([]);
    expect(errors({ text: 'x'.repeat(MAX_QUESTION_LENGTH + 1) })).toEqual([
      'Your question is too long. It has 501 characters, and 500 fit.',
    ]);
    expect(errors({ section: 'Menu' })).toEqual([
      'The page has no section “Menu” anymore. Choose another part of the page.',
    ]);
  });
});

describe('a new question', () => {
  const decide = (trustLevel: 'new' | 'trusted', publishedEditCount = 0) =>
    decideQuestionStatus(
      { trustLevel, publishedEditCount, status: 'active' },
      testConfig.moderation,
    );

  it('waits for review if an edit of the same account would', () => {
    expect(decide('new')).toBe('waiting');
    expect(decide('trusted')).toBe('open');
    expect(decide('new', testConfig.moderation.editsUntilTrusted)).toBe('open');
  });

  it('is refused for a suspended account', () => {
    expect(
      decideQuestionStatus(
        { trustLevel: 'admin', publishedEditCount: 9, status: 'suspended' },
        testConfig.moderation,
      ),
    ).toBe('refused');
  });
});

describe('a decision about a question', () => {
  const steps: QuestionStep[] = [
    'approve',
    'reject',
    'close-answered',
    'close-duplicate',
    'close-unanswerable',
    'reopen',
    'hide',
    'show',
    'withdraw',
  ];

  it('is up to the role and the state', () => {
    const table = Object.fromEntries(
      (['trusted', 'moderator'] as const).map((level) => [
        level,
        Object.fromEntries(
          QUESTION_STATUSES.map((status) => [
            status,
            questionActions(level, { status, answerCount: 0 }),
          ]),
        ),
      ]),
    );
    const close = ['close-duplicate', 'close-unanswerable'];
    expect(table).toEqual({
      trusted: {
        waiting: ['approve', 'reject'],
        open: close,
        closed: ['reopen'],
        rejected: [],
        hidden: [],
        withdrawn: [],
      },
      moderator: {
        waiting: ['approve', 'reject'],
        open: [...close, 'hide'],
        closed: ['reopen', 'hide'],
        rejected: ['show'],
        hidden: ['show'],
        withdrawn: [],
      },
    });
    for (const status of QUESTION_STATUSES) {
      const question = { status, answerCount: 0 };
      expect(questionActions('new', question)).toEqual([]);
      expect(questionActions('admin', question)).toEqual(table.moderator?.[status]);
    }
  });

  it('offers only the reasons to close that fit the answers', () => {
    const closing = (answerCount: number) =>
      questionActions('trusted', { status: 'open', answerCount });
    expect(closing(0)).toEqual(['close-duplicate', 'close-unanswerable']);
    expect(closing(2)).toEqual(['close-answered', 'close-duplicate']);
    expect(questionAfter('close-answered', { closedAs: null })).toEqual({
      status: 'closed',
      closedAs: 'answered',
    });
  });

  it('lets only the author withdraw, and only before the question is closed', () => {
    expect(isQuestionAction('withdraw')).toBe(false);
    expect(isQuestionAction('hide')).toBe(true);
    expect(isQuestionAction('constructor')).toBe(false);
    for (const level of TRUST_LEVELS) expect(mayDecideQuestion(level, 'withdraw')).toBe(false);
    expect(
      QUESTION_STATUSES.filter((s) => canDecideFrom('withdraw', { status: s, answerCount: 1 })),
    ).toEqual(['waiting', 'open']);
  });

  it('gives a state with a reason for every closed question, and for no open one', () => {
    for (const step of steps)
      for (const closedAs of [null, 'answered'] as const) {
        const after = questionAfter(step, { closedAs });
        if (after.status === 'closed') expect(after.closedAs, step).not.toBeNull();
        else if (after.status !== 'hidden') expect(after.closedAs, step).toBeNull();
      }
  });

  it('brings a hidden question back in the state that it had', () => {
    const back = (closedAs: 'duplicate' | null) =>
      questionAfter('show', questionAfter('hide', { closedAs }));
    expect(back(null)).toEqual({ status: 'open', closedAs: null });
    expect(back('duplicate')).toEqual({ status: 'closed', closedAs: 'duplicate' });
  });

  it('needs a reason only to hide a question or to show it again', () => {
    expect(checkQuestionAction('approve', ' x ')).toEqual({ reason: '', errors: [] });
    expect(checkQuestionAction('hide', ' Private  ')).toEqual({ reason: 'Private', errors: [] });
    for (const action of ['hide', 'show'] as const)
      expect(checkQuestionAction(action, ' ').errors).toHaveLength(1);
  });
});

describe('who sees a question', () => {
  const seenBy = (test: (status: QuestionStatus) => boolean) => QUESTION_STATUSES.filter(test);

  it('is everyone for an open and a closed one', () => {
    expect(seenBy((status) => isPublicQuestion({ status }))).toEqual(['open', 'closed']);
  });

  it('depends on the role for the others', () => {
    expect(seenBy((s) => canReviewQuestion('new', s))).toEqual([]);
    expect(seenBy((s) => canReviewQuestion('trusted', s))).toEqual(['waiting', 'open', 'closed']);
    expect(seenBy((s) => canReviewQuestion('moderator', s))).toEqual([...QUESTION_STATUSES]);
    expect(TRUST_LEVELS.filter(canModerateQuestions)).toEqual(['moderator', 'admin']);
  });
});
