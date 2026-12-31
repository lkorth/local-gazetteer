import type {
  AuthorStanding,
  Question,
  QuestionDetails,
  QuestionStep,
  QueuedTarget,
} from '@local-gazetteer/core';
import { decideQuestionStatus, questionAfter, routesFor } from '@local-gazetteer/core';
import type { PublishDeps, RevisionOptions } from './publish.js';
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
  /**
   * `render` is as for `submitRevision`: the seed renders everything at its end, and an import
   * leaves the page to the queue. Both choose the time.
   */
  options: {
    render?: RevisionOptions['render'];
    createdAt?: Date;
    /**
     * For an import: the question is stored as an open one or not at all, and only if nobody ever
     * asked the same on this page.
     */
    isImport?: boolean;
  } = {},
): Promise<AskResult> {
  const wanted = decideQuestionStatus(author, deps.config.moderation);
  const { render = true, isImport = false } = options;
  if (wanted === 'refused' || (isImport && wanted !== 'open')) return { status: 'refused' };
  const id = randomId();
  const renders = render === false ? NO_RENDERS : rendersOf(deps, pageSlug, render);
  const insert = (status: 'waiting' | 'open') =>
    deps.questions.insert(
      {
        id,
        pageSlug,
        details,
        authorId: author.id,
        trustLevel: author.trustLevel,
        status,
        isImport,
        now: options.createdAt ?? deps.now(),
      },
      deps.queue,
      renders,
    );
  let status = wanted;
  let outcome = await insert(status);
  // The account has another role by now, so someone looks at the question first. An import must not
  // leave such a question behind, because the next run would skip it.
  if (outcome.status === 'refused' && status === 'open' && !isImport) {
    status = 'waiting';
    outcome = await insert(status);
  }
  if (outcome.status !== 'stored') return outcome;
  const isOpen = status === 'open';
  if (!isOpen) return { status: 'stored', id, isOpen, waiting: [] };
  const waiting =
    render === 'later'
      ? renders.targets.map(({ key }) => key)
      : await renderNow(deps, outcome.version, renders);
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

export const NO_RENDERS: QuestionRenders = { targets: [] };

/** The page of a question, for the render queue. With `later`, this request doesn't render it. */
export function rendersOf(
  deps: PublishDeps,
  pageSlug: string,
  render: true | 'later' = true,
): QuestionRenders {
  const routes = routesFor(deps.config);
  const target = routes.pageTarget(pageSlug);
  const targets: QueuedTarget[] = [{ key: routes.targetKey(target), target }];
  return render === 'later'
    ? { targets }
    : { targets, heldUntil: deps.now().getTime() + FIRST_RETRY_MS };
}

export const renderNow = (deps: PublishDeps, version: number, { targets }: QuestionRenders) =>
  targets.length ? renderHeld(deps, version, targets) : Promise.resolve([]);
