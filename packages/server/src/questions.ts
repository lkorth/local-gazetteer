import type {
  AuthorStanding,
  Question,
  QuestionDetails,
  QuestionStep,
  QueuedTarget,
} from '@local-gazetteer/core';
import { decideQuestionStatus, questionAfter, routesFor } from '@local-gazetteer/core';
import type { PublishDeps } from './publish.js';
import { renderHeld } from './publish.js';
import type { AskOutcome, QuestionDecision, QuestionRenders } from './question-repository.js';
import { randomId } from './random-id.js';
import { FIRST_RETRY_MS } from './render-queue.js';

/** Asking a question and deciding about one, with the stored page that shows it (decision 0027). */

export type AskResult =
  /** `waiting` has the storage key of the page if it follows later. */
  | { status: 'stored'; id: string; isOpen: boolean; waiting: string[] }
  | Exclude<AskOutcome, { status: 'stored' }>;

/**
 * Stores a question. Only its page shows it, and which page that is never changes, so the plan of
 * what to render cannot get stale (decision 0016).
 */
export async function askQuestion(
  deps: PublishDeps,
  pageSlug: string,
  details: QuestionDetails,
  author: { id: string } & AuthorStanding,
  /** The seed renders everything at its end, and chooses the time. */
  options: { render?: boolean; createdAt?: Date } = {},
): Promise<AskResult> {
  const wanted = decideQuestionStatus(author, deps.config.moderation);
  if (wanted === 'refused') return { status: 'refused' };
  const id = randomId();
  const renders = options.render === false ? NO_RENDERS : rendersOf(deps, pageSlug);
  const insert = (status: 'waiting' | 'open') =>
    deps.questions.insert(
      {
        id,
        pageSlug,
        details,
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
  // The account has another role by now, so someone looks at the question first.
  if (outcome.status === 'refused' && status === 'open') {
    status = 'waiting';
    outcome = await insert(status);
  }
  if (outcome.status !== 'stored') return outcome;
  const isOpen = status === 'open';
  const waiting = isOpen ? await renderNow(deps, outcome.version, renders) : [];
  return { status: 'stored', id, isOpen, waiting };
}

/**
 * Does what someone decided about a question. From the transaction on, nothing but the stored page
 * can still show a question that was hidden or withdrawn, and `waiting` is not empty if that page or
 * its purge failed. The render queue then does it later.
 */
export async function changeQuestion(
  deps: PublishDeps,
  question: Question,
  step: QuestionStep,
  by: { actorId: string; reason: string; region: string | null },
  options: { render?: boolean; at?: Date } = {},
): Promise<(QuestionDecision & { status: 'changed'; waiting: string[] }) | QuestionDecision> {
  // The page has only open questions.
  const isOnPage = [question, questionAfter(step, question)].some((q) => q.status === 'open');
  const renders =
    isOnPage && options.render !== false ? rendersOf(deps, question.pageSlug) : NO_RENDERS;
  const outcome = await deps.questions.change(
    question,
    step,
    { ...by, now: options.at ?? deps.now(), newId: deps.newId },
    deps.queue,
    renders,
  );
  if (outcome.status !== 'changed') return outcome;
  return { ...outcome, waiting: await renderNow(deps, outcome.version, renders) };
}

export const NO_RENDERS: QuestionRenders = { targets: [], heldUntil: 0 };

/** The page of a question, for the render queue. */
export function rendersOf(deps: PublishDeps, pageSlug: string): QuestionRenders {
  const routes = routesFor(deps.config);
  const target = routes.pageTarget(pageSlug);
  const targets: QueuedTarget[] = [{ key: routes.targetKey(target), target }];
  return { targets, heldUntil: deps.now().getTime() + FIRST_RETRY_MS };
}

export const renderNow = (deps: PublishDeps, version: number, { targets }: QuestionRenders) =>
  targets.length ? renderHeld(deps, version, targets) : Promise.resolve([]);
