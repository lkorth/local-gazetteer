import { checkReason } from './accounts.js';
import type { ModerationConfig } from './config.js';
import type { AuthorStanding } from './moderation.js';
import { canReview, decideRevisionStatus } from './moderation.js';
import { oneLine } from './one-line.js';
import type { TrustLevel } from './page.js';

/** What a question on a page is, and who may do what with it (decision 0027). */

export const MAX_QUESTION_LENGTH = 500;

/**
 * - `missing`: the page leaves something out.
 * - `source`: a statement needs a source.
 * - `wrong`: something on the page looks wrong.
 * - `memories`: the page could use memories or photos.
 */
export const QUESTION_TYPES = ['missing', 'source', 'wrong', 'memories'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

/**
 * - `waiting`: only its author and those who review see it.
 * - `open`: everyone sees it, and it needs an answer.
 * - `closed`: everyone sees it at its own address. `closedAs` says why.
 * - `rejected`: it waited, and was never public.
 * - `hidden`: it was public, and a moderator took it off the site.
 * - `withdrawn`: its author took it back.
 */
export const QUESTION_STATUSES = [
  'waiting',
  'open',
  'closed',
  'rejected',
  'hidden',
  'withdrawn',
] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

/**
 * Why a question is closed. An edit closes it as `answered`, and so does an editor who finds that
 * the answers in plain words are enough.
 */
export type QuestionOutcome = 'answered' | 'duplicate' | 'unanswerable';

export interface Question {
  id: string;
  pageSlug: string;
  pageTitle: string;
  authorId: string;
  authorName: string;
  /** Plain text, never Markdown. */
  text: string;
  type: QuestionType;
  /**
   * The heading of the section as it was when someone asked, or null for the whole page. The page
   * can have another heading by now.
   */
  section: string | null;
  status: QuestionStatus;
  /** Set while the question is closed, and kept while a closed one is hidden. */
  closedAs: QuestionOutcome | null;
  /** Higher after every change of the status, so an old form is noticed. */
  version: number;
  createdAt: string;
  /** When it was public for the first time, or null if it never was. */
  publishedAt: string | null;
  closedAt: string | null;
  /** How many answers in plain words readers can see, as long as they can see the question. */
  answerCount: number;
}

/** An edit that answered a question. An answer in plain words is an `Answer`. */
export interface AnsweringEdit {
  revisionId: string;
  authorName: string;
  /** When the edit went live. */
  at: string;
}

/** A question that an edit answered, as the history shows it. */
export interface AnsweredQuestion {
  id: string;
  /** The words, from the copy that the edit keeps. Null if the question is not public anymore. */
  text: string | null;
}

/** True if everyone may see the question. */
export const isPublicQuestion = ({ status }: Pick<Question, 'status'>) =>
  status === 'open' || status === 'closed';

// Addresses

export const QUESTIONS_PATH = '/questions';

/** True for the id of a question. An id is random, so nobody can guess the one of a question that waits. */
export const isQuestionId = (value: string) => /^[0-9a-f]{32}$/.test(value);

/** The public page of a question. */
export const questionPath = (id: string) => `${QUESTIONS_PATH}/${id}`;

// The form

/** The fields of the form, as they were typed. */
export interface QuestionFormFields {
  text: string;
  type: string;
  /** The heading of a section, or empty for the whole page. */
  section: string;
}

export const EMPTY_QUESTION_FORM: QuestionFormFields = { text: '', type: '', section: '' };

export type QuestionDetails = Pick<Question, 'text' | 'type' | 'section'>;

export type QuestionFormResult =
  { ok: true; details: QuestionDetails } | { ok: false; errors: string[] };

const isQuestionType = (value: string): value is QuestionType =>
  (QUESTION_TYPES as readonly string[]).includes(value);

/** What can be wrong with a new question. The form and an imported list put it in their own words. */
export type QuestionProblem = 'no-text' | 'long-text' | 'unknown-type' | 'unknown-section';

export type QuestionCheck =
  { ok: true; details: QuestionDetails } | { ok: false; problems: QuestionProblem[] };

/** The rules for a new question. `sections` has the headings that the page has now. */
export function checkQuestion(
  form: QuestionFormFields,
  sections: readonly string[],
): QuestionCheck {
  const { type } = form;
  const text = oneLine(form.text);
  const section = oneLine(form.section);
  const problems: QuestionProblem[] = [];
  if (!text) problems.push('no-text');
  else if (text.length > MAX_QUESTION_LENGTH) problems.push('long-text');
  if (!isQuestionType(type)) problems.push('unknown-type');
  if (section && !sections.includes(section)) problems.push('unknown-section');
  return problems.length || !isQuestionType(type)
    ? { ok: false, problems }
    : { ok: true, details: { text, type, section: section || null } };
}

/**
 * Checks the form for a new question. The templates find the field of a problem by its words, see
 * `question-pages.ts` in render.
 */
export function checkQuestionForm(
  form: QuestionFormFields,
  sections: readonly string[],
): QuestionFormResult {
  const checked = checkQuestion(form, sections);
  if (checked.ok) return checked;
  const words: Record<QuestionProblem, string> = {
    'no-text': 'Write your question.',
    'long-text': `Your question is too long. It has ${oneLine(form.text).length} characters, and ${MAX_QUESTION_LENGTH} fit.`,
    'unknown-type': 'Choose what your question is about.',
    'unknown-section': `The page has no section “${oneLine(form.section)}” anymore. Choose another part of the page.`,
  };
  return { ok: false, errors: checked.problems.map((problem) => words[problem]) };
}

// Who may do what

/**
 * What happens to a new question. It follows the edits of the same account, but a question never
 * counts toward the trusted role, because it says little about how someone writes. A protected page
 * takes questions like any other.
 */
export function decideQuestionStatus(
  author: AuthorStanding,
  moderation: ModerationConfig,
): 'open' | 'waiting' | 'refused' {
  const status = decideRevisionStatus(author, moderation, { needsApproval: false });
  return status === 'refused' ? status : status === 'pending' ? 'waiting' : 'open';
}

/** What reviewers, moderators and admins do. */
export type QuestionAction =
  | 'approve'
  | 'reject'
  | 'close-answered'
  | 'close-duplicate'
  | 'close-unanswerable'
  | 'reopen'
  | 'hide'
  | 'show';
/** Every decision about a question. Only the author can do `withdraw`, whatever their role is. */
export type QuestionStep = QuestionAction | 'withdraw';

interface ActionRule {
  from: readonly QuestionStatus[];
  may: (level: TrustLevel) => boolean;
  needsReason: boolean;
  /** Whether readers have to see an answer in plain words, or none. Left out if it doesn't matter. */
  hasAnswers?: boolean;
}

const isModerator = (level: TrustLevel) => level === 'moderator' || level === 'admin';

const ACTIONS: Record<QuestionStep, ActionRule> = {
  approve: { from: ['waiting'], may: canReview, needsReason: false },
  reject: { from: ['waiting'], may: canReview, needsReason: false },
  'close-answered': { from: ['open'], may: canReview, needsReason: false, hasAnswers: true },
  'close-duplicate': { from: ['open'], may: canReview, needsReason: false },
  'close-unanswerable': { from: ['open'], may: canReview, needsReason: false, hasAnswers: false },
  reopen: { from: ['closed'], may: canReview, needsReason: false },
  hide: { from: ['open', 'closed'], may: isModerator, needsReason: true },
  show: { from: ['hidden', 'rejected'], may: isModerator, needsReason: true },
  // No role allows it.
  withdraw: { from: ['waiting', 'open'], may: () => false, needsReason: false },
};

export const isQuestionAction = (value: string): value is QuestionAction =>
  Object.hasOwn(ACTIONS, value) && value !== 'withdraw';

/** The state after a decision. Showing a question that was closed before closes it again. */
export function questionAfter(
  step: QuestionStep,
  { closedAs }: Pick<Question, 'closedAs'>,
): Pick<Question, 'status' | 'closedAs'> {
  switch (step) {
    case 'approve':
    case 'reopen':
      return { status: 'open', closedAs: null };
    case 'reject':
      return { status: 'rejected', closedAs: null };
    case 'close-answered':
      return { status: 'closed', closedAs: 'answered' };
    case 'close-duplicate':
      return { status: 'closed', closedAs: 'duplicate' };
    case 'close-unanswerable':
      return { status: 'closed', closedAs: 'unanswerable' };
    case 'hide':
      return { status: 'hidden', closedAs };
    case 'show':
      return { status: closedAs === null ? 'open' : 'closed', closedAs };
    case 'withdraw':
      return { status: 'withdrawn', closedAs: null };
  }
}

/** True if the question can change like this from the state that it is in. */
export function canDecideFrom(
  step: QuestionStep,
  { status, answerCount }: Pick<Question, 'status' | 'answerCount'>,
): boolean {
  const hasAnswers = answersNeeded(step);
  return (
    ACTIONS[step].from.includes(status) &&
    (hasAnswers === undefined || hasAnswers === answerCount > 0)
  );
}

/** Whether the step is only for a question with answers, or only for one without. */
export const answersNeeded = (step: QuestionStep): boolean | undefined => ACTIONS[step].hasAnswers;

/** What the role allows. `withdraw` does not depend on it. */
export const mayDecideQuestion = (level: TrustLevel, step: QuestionStep) =>
  ACTIONS[step].may(level);

/** What an account with this role can do with a question in this state. */
export function questionActions(
  level: TrustLevel,
  question: Pick<Question, 'status' | 'answerCount'>,
): QuestionAction[] {
  return (Object.keys(ACTIONS) as QuestionStep[]).filter(
    (step): step is QuestionAction =>
      canDecideFrom(step, question) && mayDecideQuestion(level, step),
  );
}

/** True for a role that sees the list of all questions, also of the hidden ones. */
export const canModerateQuestions = isModerator;

/**
 * True if the role sees this question on the moderation pages. Moderators see every one. Other
 * reviewers see those that wait and those that everyone sees.
 */
export function canReviewQuestion(level: TrustLevel, status: QuestionStatus): boolean {
  return (
    isModerator(level) ||
    (canReview(level) && (status === 'waiting' || isPublicQuestion({ status })))
  );
}

/** Checks the reason of a decision. Only hiding and showing need one. */
export function checkQuestionAction(
  action: QuestionAction,
  reasonInput: string,
): { reason: string; errors: string[] } {
  return ACTIONS[action].needsReason
    ? checkReason(reasonInput, 'moderators')
    : { reason: '', errors: [] };
}

/** A decision about a question, from the audit log. */
export interface QuestionChange {
  step: QuestionStep;
  actorName: string;
  at: string;
  reason: string;
}
