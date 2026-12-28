import type { GazetteerConfig } from '@local-gazetteer/core';
import { diffHunks, diffLines, routesFor } from '@local-gazetteer/core';
import type { ReviewItem } from '@local-gazetteer/render';
import {
  MODERATION_PATH,
  REVIEW_PATH,
  html,
  moderationParts,
  problemTexts,
  renderMessage,
  renderModeration,
  renderReviewQueue,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import { D1AccountRepository, mayReview } from './accounts.js';
import { field } from './auth-routes.js';
import { D1PageRepository } from './d1-repository.js';
import { createPublishDeps } from './deps.js';
import { UPDATES_LATER, edgeCache } from './edit-routes.js';
import { titleInSource } from './own-edits.js';
import { approveRevision } from './publish.js';
import type { AppCtx, AppEnv } from './session.js';
import { appContext, csrfMatches, page, redirectToSignIn, requestRegion } from './session.js';

/** Pending edits shown at once. The oldest come first. */
const QUEUE_LIMIT = 30;

/**
 * The overview of `/admin`, and the review queue, where trusted editors approve or reject the edits
 * of new accounts.
 */
export function registerReviewRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  const routes = routesFor(config);

  app.get(MODERATION_PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    const ctx = await appContext(c, config);
    if (!mayReview(session.account) || !ctx.moderation) return notAllowed(c, config);
    // An overview of one part would only be an extra step.
    const [first, ...others] = moderationParts(ctx, ctx.moderation);
    if (first && !others.length) return c.redirect(first.path, 303);
    return page(c, renderModeration(ctx, ctx.moderation));
  });

  app.get(REVIEW_PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    if (!mayReview(session.account)) return notAllowed(c, config);
    const repo = new D1PageRepository(c.env.DB);
    const pending = await repo.pendingRevisions(QUEUE_LIMIT);
    // One item at a time, so at most one diff table is in memory at once.
    const items: ReviewItem[] = [];
    for (const revision of pending) {
      const [record, parent, current] = await Promise.all([
        repo.getRevision(revision.id),
        revision.parentRevisionId ? repo.getRevision(revision.parentRevisionId) : null,
        repo.getPage(revision.slug),
      ]);
      const source = record?.source ?? '';
      items.push({
        revision,
        title: current?.title ?? titleInSource(source, revision.slug),
        pagePath: routes.pagePath(revision.slug),
        hunks: diffHunks(diffLines(parent?.source ?? '', source)),
        stale: (current?.currentRevisionId ?? null) !== revision.parentRevisionId,
      });
    }
    return page(c, renderReviewQueue(await appContext(c, config), items));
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
    const action = field(form.action);
    let waiting = 0;

    if (action === 'approve') {
      const result = await approveRevision(
        await createPublishDeps(c.env, config, {
          origin: config.site.origin,
          cache: edgeCache(),
          waitUntil: (promise) => c.executionCtx.waitUntil(promise),
        }),
        revision.id,
      );
      if (!result.ok)
        return page(
          c,
          renderMessage(await appContext(c, config), {
            title: 'This edit could not be approved',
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
      // Someone else decided first. Nothing changed, so there is nothing to record.
      if (!(await repo.rejectRevision(revision.id))) return c.redirect(REVIEW_PATH, 303);
    } else {
      return c.redirect(REVIEW_PATH, 303);
    }
    await accounts.audit({
      id: crypto.randomUUID(),
      actorId: session.account.id,
      action: `revision.${action}`,
      target: revision.id,
      region: requestRegion(c),
      createdAt: new Date().toISOString(),
    });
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

async function notAllowed(c: AppCtx, config: GazetteerConfig) {
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title: 'Only trusted editors review edits',
      path: c.req.path,
      paragraphs: ['Your account becomes trusted after a few of your edits are approved.'],
    }),
    403,
  );
}
