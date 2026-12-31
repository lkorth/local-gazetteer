import { checkReason } from './accounts.js';
import type { ModerationConfig } from './config.js';
import type { AuthorStanding } from './moderation.js';
import { canReview } from './moderation.js';
import type { TrustLevel } from './page.js';
import type { Question } from './questions.js';
import { decideQuestionStatus, isPublicQuestion } from './questions.js';

/**
 * What an answer in plain words is, and who may do what with it (decision 0027). An edit that
 * answers a question is an `AnsweringEdit` in `questions.ts`.
 */

/** Longer than a question, because someone can share a memory. */
export const MAX_ANSWER_LENGTH = 2000;

/**
 * - `waiting`: only its author and those who review see it.
 * - `published`: everyone sees it, as long as they can see its question.
 * - `rejected`: it waited, and was never public.
 * - `hidden`: it was public, and a moderator took it off the site.
 * - `withdrawn`: its author took it back.
 */
export const ANSWER_STATUSES = ['waiting', 'published', 'rejected', 'hidden', 'withdrawn'] as const;
export type AnswerStatus = (typeof ANSWER_STATUSES)[number];

export interface Answer {
  id: string;
  questionId: string;
  authorId: string;
  authorName: string;
  /** Plain text, never Markdown. It can have line breaks. */
  text: string;
  status: AnswerStatus;
  /** Higher after every change of the status, so an old form is noticed. */
  version: number;
  createdAt: string;
}

/** An answer with the question that it belongs to. */
export interface AnswerToQuestion extends Answer {
  question: Pick<Question, 'id' | 'pageSlug' | 'pageTitle' | 'text' | 'status'>;
}

/** True if everyone may see the answer. Hiding a question hides its answers too. */
export const isPublicAnswer = (
  { status }: Pick<Answer, 'status'>,
  question: Pick<Question, 'status'>,
) => status === 'published' && isPublicQuestion(question);

/** True for an open question with an answer that nobody has worked into its page yet. */
export const needsEdit = ({ status, answerCount }: Pick<Question, 'status' | 'answerCount'>) =>
  status === 'open' && answerCount > 0;

// The form

/**
 * The text as the site keeps it: without spaces at the ends of its lines, with at most one empty line
 * in a row, and without the invisible characters that can turn the text around it.
 */
export function tidyText(value: string): string {
  return value
    .replace(/\r\n?|[\p{Zl}\p{Zp}]/gu, '\n')
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[^\S\n]+|[^\P{Cc}\n]+/gu, ' ')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Checks a new answer. The templates find the field of a problem by its words, see
 * `answer-pages.ts` in render.
 */
export function checkAnswer(
  input: string,
): { ok: true; text: string } | { ok: false; errors: string[] } {
  const text = tidyText(input);
  if (!text) return { ok: false, errors: ['Write your answer.'] };
  if (text.length > MAX_ANSWER_LENGTH)
    return {
      ok: false,
      errors: [
        `Your answer is too long. It has ${text.length} characters, and ${MAX_ANSWER_LENGTH} fit.`,
      ],
    };
  return { ok: true, text };
}

// Who may do what

/**
 * What happens to a new answer. As with a question, it follows the edits of the same account and
 * never counts toward the trusted role.
 */
export function decideAnswerStatus(
  author: AuthorStanding,
  moderation: ModerationConfig,
): 'published' | 'waiting' | 'refused' {
  const status = decideQuestionStatus(author, moderation);
  return status === 'open' ? 'published' : status;
}

/** What reviewers, moderators and admins do. */
export type AnswerAction = 'approve' | 'reject' | 'hide' | 'show';
/** Every decision about an answer. Only the author can do `withdraw`, whatever their role is. */
export type AnswerStep = AnswerAction | 'withdraw';

interface ActionRule {
  from: readonly AnswerStatus[];
  to: AnswerStatus;
  may: (level: TrustLevel) => boolean;
  needsReason: boolean;
}

const isModerator = (level: TrustLevel) => level === 'moderator' || level === 'admin';

const ACTIONS: Record<AnswerStep, ActionRule> = {
  approve: { from: ['waiting'], to: 'published', may: canReview, needsReason: false },
  reject: { from: ['waiting'], to: 'rejected', may: canReview, needsReason: false },
  hide: { from: ['published'], to: 'hidden', may: isModerator, needsReason: true },
  show: { from: ['hidden', 'rejected'], to: 'published', may: isModerator, needsReason: true },
  // No role allows it.
  withdraw: {
    from: ['waiting', 'published'],
    to: 'withdrawn',
    may: () => false,
    needsReason: false,
  },
};

export const isAnswerAction = (value: string): value is AnswerAction =>
  Object.hasOwn(ACTIONS, value) && value !== 'withdraw';

export const answerAfter = (step: AnswerStep): AnswerStatus => ACTIONS[step].to;

/** True if the answer can change like this from the state that it is in. */
export const canDecideAnswerFrom = (step: AnswerStep, status: AnswerStatus) =>
  ACTIONS[step].from.includes(status);

/** What the role allows. `withdraw` does not depend on it. */
export const mayDecideAnswer = (level: TrustLevel, step: AnswerStep) => ACTIONS[step].may(level);

/** What an account with this role can do with an answer in this state. */
export function answerActions(level: TrustLevel, status: AnswerStatus): AnswerAction[] {
  return (Object.keys(ACTIONS) as AnswerStep[]).filter(
    (step): step is AnswerAction =>
      canDecideAnswerFrom(step, status) && mayDecideAnswer(level, step),
  );
}

/**
 * True if the role sees this answer on the moderation pages. Moderators see every one. Other
 * reviewers see those that wait and those that readers see, as long as the question is public.
 */
export function canReviewAnswer(
  level: TrustLevel,
  { status }: Pick<Answer, 'status'>,
  question: Pick<Question, 'status'>,
): boolean {
  return (
    isModerator(level) ||
    (canReview(level) &&
      isPublicQuestion(question) &&
      (status === 'waiting' || status === 'published'))
  );
}

/** Checks the reason of a decision. Only hiding and showing need one. */
export function checkAnswerAction(
  action: AnswerAction,
  reasonInput: string,
): { reason: string; errors: string[] } {
  return ACTIONS[action].needsReason
    ? checkReason(reasonInput, 'moderators')
    : { reason: '', errors: [] };
}

/** A decision about an answer, from the audit log. */
export interface AnswerChange {
  step: AnswerStep;
  actorName: string;
  at: string;
  reason: string;
}
