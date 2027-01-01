import type { GazetteerConfig, RevisionSummary } from '@local-gazetteer/core';
import {
  ReviewRefusedError,
  canReadReports,
  canReviewPage,
  diffHunks,
  diffLines,
  routesFor,
} from '@local-gazetteer/core';
import type { ReviewItem } from '@local-gazetteer/render';
import {
  MODERATION_PATH,
  REVIEW_PATH,
  html,
  problemTexts,
  renderMessage,
  renderModeration,
  renderReviewQueue,
  revisionPath,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import type { Account } from './accounts.js';
import { D1AccountRepository, mayProtectPages, mayRebuildSite, mayReview } from './accounts.js';
import { field } from './auth-routes.js';
import { D1PageRepository } from './d1-repository.js';
import { createPublishDeps } from './deps.js';
import { UPDATES_LATER, edgeCache } from './edit-routes.js';
import { titleInSource } from './own-edits.js';
import { D1PhotoRepository } from './photo-repository.js';
import { photosOfSource } from './photos-in-text.js';
import { combineWithPage } from './combined-edits.js';
import { approveCombinedEdit, approveRevision } from './publish.js';
import { loadPublished } from './revision-text.js';
import { D1AnswerRepository } from './answer-repository.js';
import { D1QuestionRepository } from './question-repository.js';
import { D1Reports } from './reports.js';
import { D1VocabularyRepository } from './vocabulary-repository.js';
import { currentLook, siteUpdateOf } from './site-rebuild.js';
import type { AppCtx, AppEnv } from './session.js';
import { appContext, csrfMatches, page, redirectToSignIn, requestRegion } from './session.js';

/** Pending edits shown at once. The oldest come first. */
const QUEUE_LIMIT = 30;

/**
 * The overview of `/admin`, and the review queue, where trusted editors approve or reject the edits
 * that wait. Edits of protected pages are only for moderators and admins (decision 0023).
 */
export function registerReviewRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  const routes = routesFor(config);

  app.get(MODERATION_PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    const ctx = await appContext(c, config);
    if (!mayReview(session.account) || !ctx.moderation) return notAllowed(c, config);
    const update = mayRebuildSite(session.account)
      ? await siteUpdateOf(c.env.DB, await currentLook(c.env, config))
      : null;
    // While an update runs, its own page says what to do.
    const isOutdated = update !== null && !update.isRunning && update.isOutdated;
    return page(c, renderModeration(ctx, ctx.moderation, { isOutdated }));
  });

  app.get(REVIEW_PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    if (!mayReview(session.account)) return notAllowed(c, config);
    const repo = new D1PageRepository(c.env.DB);
    const protects = mayProtectPages(session.account);
    const pending = await repo.pendingRevisions(QUEUE_LIMIT, { withoutProtected: !protects });
    // One item at a time, so at most one diff table is in memory at once.
    const photos = new D1PhotoRepository(c.env.DB);
    const questions = new D1QuestionRepository(c.env.DB);
    const vocabulary = await new D1VocabularyRepository(c.env.DB).load();
    const items: ReviewItem[] = [];
    for (const revision of pending) {
      const [record, parent, current, needsApproval, answers, replaced] = await Promise.all([
        repo.getRevision(revision.id),
        revision.parentRevisionId ? repo.getRevision(revision.parentRevisionId) : null,
        loadPublished(repo, revision.slug),
        repo.needsApproval(revision.slug),
        questions.openTickedBy(revision.id),
        repo.replacedBy(revision.id),
      ]);
      // Someone protected the page after the list was read.
      if (needsApproval && !protects) continue;
      // Someone hid the edit after the list was read, which also rejected it.
      if (!record || record.hidden) continue;
      const { source } = record;
      const isStale = (current?.page.currentRevisionId ?? null) !== revision.parentRevisionId;
      const combined =
        isStale && current
          ? await combineWithPage(config, vocabulary, parent, current, record)
          : null;
      const hidden = parent?.hidden === true;
      // What an approval changes: the page that the edit started from, or the page as it is now.
      const [before, after] =
        combined?.kind === 'ready'
          ? [current?.source ?? '', combined.source]
          : [parent?.hidden ? '' : (parent?.source ?? ''), source];
      items.push({
        revision,
        title: current?.page.title ?? titleInSource(source, revision.slug),
        pagePath: routes.pagePath(revision.slug),
        hunks: hidden ? null : diffHunks(diffLines(before, after)),
        // The photos that the edit adds come from a comparison too.
        photos: hidden
          ? null
          : await photosOfSource(photos, config, after, session.account, before),
        questions: answers,
        needsApproval,
        stale: !isStale
          ? null
          : combined?.kind === 'ready'
            ? { kind: 'ready', ...combined.seen }
            : (combined ?? { kind: 'unknown' }),
        isOwn: revision.authorId === session.account.id,
        replaced,
      });
    }
    const [waitingPhotos, waitingCorrections, waitingQuestions, waitingAnswers, reports] =
      await Promise.all([
        photos.waiting(QUEUE_LIMIT),
        photos.waitingCorrections(QUEUE_LIMIT, session.account.id),
        questions.waiting(QUEUE_LIMIT),
        new D1AnswerRepository(c.env.DB).waiting(QUEUE_LIMIT),
        canReadReports(session.account.trustLevel) ? new D1Reports(c.env.DB).open() : [],
      ]);
    return page(
      c,
      renderReviewQueue(
        await appContext(c, config),
        items,
        waitingPhotos,
        waitingQuestions,
        waitingAnswers,
        waitingCorrections,
        reports,
      ),
    );
  });

  // The address of the form below, for example after a reload of its answer.
  app.get(`${REVIEW_PATH}/:id`, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c, REVIEW_PATH);
    if (!mayReview(session.account)) return notAllowed(c, config);
    const repo = new D1PageRepository(c.env.DB);
    const revision = await repo.getRevisionSummary(c.req.param('id'));
    if (!revision) return c.notFound();
    return (await mayDecide(repo, session.account, revision))
      ? c.redirect(REVIEW_PATH, 303)
      : onlyModerators(c, config);
  });

  app.post(`${REVIEW_PATH}/:id`, async (c) => {
    const session = c.get('session');
    const form = await c.req.parseBody();
    if (!session) return c.redirect(`/login?next=${encodeURIComponent(REVIEW_PATH)}`, 303);
    // A stale form, for example from before a new sign-in: show the queue again.
    if (!csrfMatches(session, form.csrf)) return c.redirect(REVIEW_PATH, 303);
    if (!mayReview(session.account)) return notAllowed(c, config);
    const repo = new D1PageRepository(c.env.DB);
    const accounts = new D1AccountRepository(c.env.DB);
    const revision = await repo.getRevisionSummary(c.req.param('id'));
    if (!revision) return c.notFound();
    if (!(await mayDecide(repo, session.account, revision))) return onlyModerators(c, config);
    // The author sent a newer version while the reviewer was reading. It isn't what they saw.
    const replaced = async () =>
      page(
        c,
        renderMessage(await appContext(c, config), {
          title: 'There’s a newer version of this edit',
          path: c.req.path,
          paragraphs: [
            `${revision.authorName} sent a newer version while you were reviewing this one, so nothing changed. If the new version needs a review, it’s in the queue.`,
            html`<a href="${REVIEW_PATH}">Back to the review queue</a>`,
          ],
        }),
        409,
      );
    /** Another reviewer approved it together with newer changes of the page. */
    const approved = async (slug: string, id: string) =>
      page(
        c,
        renderMessage(await appContext(c, config), {
          title: 'Someone already approved this edit',
          path: c.req.path,
          paragraphs: [
            html`Another reviewer approved it while you were reviewing it, so your decision changed nothing. <a href="${revisionPath(slug, id)}">See what went live</a>`,
            html`<a href="${REVIEW_PATH}">Back to the review queue</a>`,
          ],
        }),
        409,
      );
    if (revision.combinedAs) return approved(revision.slug, revision.combinedAs);
    if (revision.replaced) return replaced();
    const action = field(form.action);
    const region = requestRegion(c);
    // Someone protected the page, changed the account of the reviewer or sent a newer version after
    // the look above.
    const refused = async () => {
      const account = await accounts.find(session.account.id);
      if (!account || !mayReview(account)) return noLongerAllowed(c, config);
      if (!(await mayDecide(repo, account, revision)))
        return onlyModerators(c, config, { withMenu: false });
      const latest = await repo.getRevisionSummary(revision.id);
      if (latest?.combinedAs) return approved(latest.slug, latest.combinedAs);
      if (latest?.replaced) return replaced();
      // The reason is gone again, so the queue still has the edit.
      return c.redirect(REVIEW_PATH, 303);
    };
    let waiting = 0;

    if (action === 'approve') {
      const deps = await createPublishDeps(c.env, config, {
        origin: config.site.origin,
        cache: edgeCache(),
        waitUntil: (promise) => c.executionCtx.waitUntil(promise),
      });
      const reviewer = { id: session.account.id, region };
      // The form names the version of the page that it showed the edit on top of.
      const currentRevisionId = field(form.current_revision_id);
      const result = currentRevisionId
        ? await approveCombinedEdit(deps, revision.id, reviewer, {
            currentRevisionId,
            hash: field(form.result_hash),
          })
        : await approveRevision(deps, revision.id, reviewer);
      if (!result.ok && result.refused) return refused();
      if (!result.ok)
        return page(
          c,
          renderMessage(await appContext(c, config), {
            title: 'This edit couldn’t be approved',
            path: c.req.path,
            paragraphs: [
              ...problemTexts(config, result.errors),
              html`<a href="${REVIEW_PATH}">Back to the review queue</a>`,
            ],
          }),
          409,
        );
      await accounts.recordPublishedEdit(revision.authorId, config.moderation);
      if (result.status === 'published') waiting = result.waiting.length;
    } else if (action === 'reject') {
      try {
        // If someone else decided first, this changes nothing.
        await repo.rejectRevision(revision.id, {
          id: crypto.randomUUID(),
          reviewerId: session.account.id,
          region,
          at: new Date().toISOString(),
        });
      } catch (error) {
        if (error instanceof ReviewRefusedError) return refused();
        throw error;
      }
    }
    if (waiting)
      return page(
        c,
        renderMessage(await appContext(c, config), {
          title: 'The edit is approved and published',
          path: c.req.path,
          paragraphs: [UPDATES_LATER, html`<a href="${REVIEW_PATH}">Back to the review queue</a>`],
        }),
      );
    return c.redirect(REVIEW_PATH, 303);
  });
}

/** False if the edit waits for a moderator and the account is none. */
async function mayDecide(
  repo: D1PageRepository,
  account: Account,
  { slug, status }: RevisionSummary,
): Promise<boolean> {
  if (status !== 'pending') return true;
  return canReviewPage(account.trustLevel, { needsApproval: await repo.needsApproval(slug) });
}

/** For a trusted editor who gets to an edit of a protected page. */
async function onlyModerators(c: AppCtx, config: GazetteerConfig, options?: { withMenu: boolean }) {
  return page(
    c,
    renderMessage(await appContext(c, config, options), {
      title: 'This edit needs a moderator',
      path: c.req.path,
      paragraphs: [
        'Every change to this page needs approval by a moderator or an admin, so you can’t approve or reject this edit.',
        html`<a href="${REVIEW_PATH}">Back to the review queue</a>`,
      ],
    }),
    403,
  );
}

/** For a reviewer who was demoted or suspended during the request. */
async function noLongerAllowed(c: AppCtx, config: GazetteerConfig) {
  return page(
    c,
    renderMessage(await appContext(c, config, { withMenu: false }), {
      title: 'You can no longer review edits',
      path: c.req.path,
      paragraphs: [
        'An admin changed your account before your decision went through. Nothing changed, and this edit is still waiting for review.',
      ],
    }),
    403,
  );
}

async function notAllowed(c: AppCtx, config: GazetteerConfig) {
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title: 'Only trusted editors can review edits',
      path: c.req.path,
      paragraphs: ['Your account becomes trusted after a few of your edits are approved.'],
    }),
    403,
  );
}
