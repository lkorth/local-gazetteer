import type { Answer, AnswerStep, AuthorStanding, Question } from '@local-gazetteer/core';
import { answerAfter, decideAnswerStatus } from '@local-gazetteer/core';
import type { AnswerOutcome } from './answer-repository.js';
import type { PublishDeps } from './publish.js';
import type { QuestionDecision } from './question-repository.js';
import { NO_RENDERS, renderNow, rendersOf } from './questions.js';
import { randomId } from './random-id.js';

/**
 * Answering a question in plain words and deciding about an answer, with the stored page that says
 * that the question has an answer (decision 0027).
 */

export type AnswerResult =
  /** `waiting` has the storage key of the page if it follows later. */
  | { status: 'stored'; id: string; isPublished: boolean; waiting: string[] }
  | Exclude<AnswerOutcome, { status: 'stored' }>;

/** Stores an answer. As with a question, only the page of the question can get stale. */
export async function answerQuestion(
  deps: PublishDeps,
  question: Pick<Question, 'id' | 'pageSlug'>,
  text: string,
  author: { id: string } & AuthorStanding,
  /** The seed renders everything at its end, and chooses the time. */
  options: { render?: boolean; createdAt?: Date } = {},
): Promise<AnswerResult> {
  const wanted = decideAnswerStatus(author, deps.config.moderation);
  if (wanted === 'refused') return { status: 'refused' };
  const id = randomId();
  const renders = options.render === false ? NO_RENDERS : rendersOf(deps, question.pageSlug);
  const insert = (status: 'waiting' | 'published') =>
    deps.answers.insert(
      {
        id,
        questionId: question.id,
        text,
        authorId: author.id,
        trustLevel: author.trustLevel,
        status,
        now: options.createdAt ?? deps.now(),
      },
      deps.queue,
      renders,
    );
  let status = wanted;
  let outcome = await insert(status);
  // The account has another role by now, so someone looks at the answer first.
  if (outcome.status === 'refused' && status === 'published') {
    status = 'waiting';
    outcome = await insert(status);
  }
  if (outcome.status !== 'stored') return outcome;
  const isPublished = status === 'published';
  const waiting = isPublished ? await renderNow(deps, outcome.version, renders) : [];
  return { status: 'stored', id, isPublished, waiting };
}

/**
 * Does what someone decided about an answer. The page of the question renders after every change
 * that readers can see, whatever the state of the question was when the request read it, because
 * someone can open the question again at the same moment.
 */
export async function changeAnswer(
  deps: PublishDeps,
  answer: Pick<Answer, 'id' | 'version' | 'status'> & { question: Pick<Question, 'pageSlug'> },
  step: AnswerStep,
  by: { actorId: string; reason: string; region: string | null },
  options: { render?: boolean; at?: Date } = {},
): Promise<(QuestionDecision & { status: 'changed'; waiting: string[] }) | QuestionDecision> {
  const isSeen = answer.status === 'published' || answerAfter(step) === 'published';
  const renders =
    isSeen && options.render !== false ? rendersOf(deps, answer.question.pageSlug) : NO_RENDERS;
  const outcome = await deps.answers.change(
    answer,
    step,
    { ...by, now: options.at ?? deps.now(), newId: deps.newId },
    deps.queue,
    renders,
  );
  if (outcome.status !== 'changed') return outcome;
  return { ...outcome, waiting: await renderNow(deps, outcome.version, renders) };
}
