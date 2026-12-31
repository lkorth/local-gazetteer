import { describe, expect, it } from 'vitest';
import type { AnswerStep } from '../src/index.js';
import {
  ANSWER_STATUSES,
  MAX_ANSWER_LENGTH,
  QUESTION_STATUSES,
  TRUST_LEVELS,
  answerActions,
  answerAfter,
  canDecideAnswerFrom,
  canReviewAnswer,
  checkAnswer,
  checkAnswerAction,
  decideAnswerStatus,
  isAnswerAction,
  isPublicAnswer,
  mayDecideAnswer,
  needsEdit,
  tidyText,
} from '../src/index.js';
import { testConfig } from '../src/testing/index.js';

describe('the text of an answer', () => {
  it('keeps its paragraphs and lines, and nothing that a reader cannot see', () => {
    expect(tidyText('  Ann dug it. \r\n\r\n\r\n\r\nIn\t1926,\rwith  Bob.\u2028Twice. \n')).toBe(
      'Ann dug it.\n\nIn 1926,\nwith Bob.\nTwice.',
    );
    expect(tidyText('a\u202eb\u0000c\u200f')).toBe('ab c');
    expect(tidyText(' \n \u200e \n')).toBe('');
  });

  it('has to be there, and has a limit', () => {
    expect(checkAnswer(' \n ')).toEqual({ ok: false, errors: ['Write your answer.'] });
    // A browser counts a line break as one character, and sends two.
    const lines = 'x\r\n'.repeat(MAX_ANSWER_LENGTH / 2);
    expect(checkAnswer(lines)).toEqual({ ok: true, text: lines.replaceAll('\r', '').trim() });
    expect(checkAnswer('x'.repeat(MAX_ANSWER_LENGTH + 1))).toEqual({
      ok: false,
      errors: ['Your answer is too long. It has 2001 characters, and 2000 fit.'],
    });
  });
});

describe('a new answer', () => {
  it('waits, goes live or is refused as an edit of the same account', () => {
    const decide = (trustLevel: 'new' | 'trusted', status: 'active' | 'suspended' = 'active') =>
      decideAnswerStatus({ trustLevel, publishedEditCount: 0, status }, testConfig.moderation);
    expect(decide('new')).toBe('waiting');
    expect(decide('trusted')).toBe('published');
    expect(decide('trusted', 'suspended')).toBe('refused');
  });
});

describe('a decision about an answer', () => {
  it('is up to the role and the state', () => {
    const table = (level: 'new' | 'trusted' | 'moderator' | 'admin') =>
      Object.fromEntries(ANSWER_STATUSES.map((status) => [status, answerActions(level, status)]));
    const review = ['approve', 'reject'];
    const none = { published: [], rejected: [], hidden: [], withdrawn: [] };
    expect(table('new')).toEqual({ ...none, waiting: [] });
    expect(table('trusted')).toEqual({ ...none, waiting: review });
    expect(table('moderator')).toEqual({
      waiting: review,
      published: ['hide'],
      rejected: ['show'],
      hidden: ['show'],
      withdrawn: [],
    });
    expect(table('admin')).toEqual(table('moderator'));
  });

  it('lets only the author withdraw', () => {
    expect(isAnswerAction('withdraw')).toBe(false);
    expect(isAnswerAction('hide')).toBe(true);
    expect(isAnswerAction('constructor')).toBe(false);
    for (const level of TRUST_LEVELS) expect(mayDecideAnswer(level, 'withdraw')).toBe(false);
    expect(ANSWER_STATUSES.filter((s) => canDecideAnswerFrom('withdraw', s))).toEqual([
      'waiting',
      'published',
    ]);
  });

  it('leads to a state that it cannot start from', () => {
    const steps: AnswerStep[] = ['approve', 'reject', 'hide', 'show', 'withdraw'];
    for (const step of steps) expect(canDecideAnswerFrom(step, answerAfter(step))).toBe(false);
  });

  it('needs a reason to hide or show', () => {
    expect(checkAnswerAction('approve', '')).toEqual({ reason: '', errors: [] });
    for (const action of ['hide', 'show'] as const) {
      expect(checkAnswerAction(action, ' ').errors).toHaveLength(1);
      expect(checkAnswerAction(action, ' Private ')).toEqual({ reason: 'Private', errors: [] });
    }
  });
});

describe('an answer and its question', () => {
  it('are public only together', () => {
    const seen = QUESTION_STATUSES.flatMap((question) =>
      ANSWER_STATUSES.filter((status) => isPublicAnswer({ status }, { status: question })).map(
        (status) => `${question} ${status}`,
      ),
    );
    expect(seen).toEqual(['open published', 'closed published']);
  });

  it('show on the moderation pages to reviewers only while the question is public', () => {
    const seen = (level: 'new' | 'trusted' | 'moderator', question: 'open' | 'hidden') =>
      ANSWER_STATUSES.filter((status) => canReviewAnswer(level, { status }, { status: question }));
    expect(seen('new', 'open')).toEqual([]);
    expect(seen('trusted', 'open')).toEqual(['waiting', 'published']);
    expect(seen('trusted', 'hidden')).toEqual([]);
    expect(seen('moderator', 'hidden')).toEqual(ANSWER_STATUSES);
  });

  it('need an edit of the page only while the question is open', () => {
    expect(QUESTION_STATUSES.filter((status) => needsEdit({ status, answerCount: 1 }))).toEqual([
      'open',
    ]);
    expect(needsEdit({ status: 'open', answerCount: 0 })).toBe(false);
  });
});
