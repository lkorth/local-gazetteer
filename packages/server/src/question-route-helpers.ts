import type { GazetteerConfig } from '@local-gazetteer/core';
import { REVIEW_PATH, html, renderMessage, signInPath } from '@local-gazetteer/render';
import { createPublishDeps } from './deps.js';
import { edgeCache } from './edit-routes.js';
import type { AppCtx } from './session.js';
import { appContext, page } from './session.js';

/** What the routes of questions and those of their answers share (decision 0027). */

const ROWS_PER_PAGE = 30;

export const pageNumber = (value: string | null | undefined) =>
  value && /^[1-9]\d{0,5}$/.test(value) ? Number(value) : 1;

/** One page of a list, and whether another one follows. */
export async function onePage<Row>(
  number: number,
  load: (window: { limit: number; offset: number }) => Promise<Row[]>,
): Promise<{ rows: Row[]; page: number; hasNext: boolean }> {
  // One more than fits, to know if another page follows.
  const rows = await load({
    limit: ROWS_PER_PAGE + 1,
    offset: (number - 1) * ROWS_PER_PAGE,
  });
  return {
    rows: rows.slice(0, ROWS_PER_PAGE),
    page: number,
    hasNext: rows.length > ROWS_PER_PAGE,
  };
}

/** The change is saved, but the stored page that shows it could not be updated yet. */
export async function followsLater(
  c: AppCtx,
  config: GazetteerConfig,
  title: string,
  next: { path: string; label: string },
) {
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title,
      path: c.req.path,
      paragraphs: [
        'The page that the question is about still shows the old version. The site updates it automatically, usually within an hour.',
        html`<a href="${next.path}">${next.label}</a>`,
      ],
    }),
  );
}

/** For someone who was signed out before they sent the form. */
export async function notWithdrawn(
  c: AppCtx,
  config: GazetteerConfig,
  next: string,
  what: 'question' | 'answer',
) {
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title: 'You’re signed out',
      path: c.req.path,
      paragraphs: [
        `Your ${what} isn’t withdrawn.`,
        html`<a href="${signInPath(next)}">Sign in</a>, and then withdraw it again.`,
      ],
    }),
    401,
  );
}

export const publishDeps = (c: AppCtx, config: GazetteerConfig) =>
  createPublishDeps(c.env, config, { origin: config.site.origin, cache: edgeCache() });

export const BACK_TO_QUEUE = 'Back to the review queue';

export async function alreadyDecided(
  c: AppCtx,
  config: GazetteerConfig,
  what: 'question' | 'answer',
) {
  return renderMessage(await appContext(c, config), {
    title: 'Someone else decided first',
    path: c.req.path,
    paragraphs: [
      `Readers can’t see this ${what} anymore, so your decision didn’t change anything.`,
      html`<a href="${REVIEW_PATH}">${BACK_TO_QUEUE}</a>`,
    ],
  });
}

export async function notAllowed(
  c: AppCtx,
  config: GazetteerConfig,
  options?: { withMenu: boolean },
) {
  return page(
    c,
    renderMessage(await appContext(c, config, options), {
      title: 'Your account can’t do this',
      path: c.req.path,
      paragraphs: [
        'Trusted editors review questions and answers, and close questions. Only moderators and admins hide them or show them again.',
      ],
    }),
    403,
  );
}
