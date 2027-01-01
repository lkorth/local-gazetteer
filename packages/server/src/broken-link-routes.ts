import type { GazetteerConfig } from '@local-gazetteer/core';
import { BROKEN_LINKS_PATH, renderBrokenLinks, renderMessage } from '@local-gazetteer/render';
import type { Hono } from 'hono';
import { mayReview } from './accounts.js';
import { field } from './auth-routes.js';
import { checksLinks } from './link-checks.js';
import { D1ExternalLinks } from './link-repository.js';
import type { AppCtx, AppEnv } from './session.js';
import { appContext, csrfMatches, page, redirectToSignIn, requestRegion } from './session.js';

const LINKS_SHOWN = 100;

/** The list of broken links, for everyone who reviews edits (decision 0034). */
export function registerBrokenLinkRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  if (!checksLinks(config)) return;

  app.get(BROKEN_LINKS_PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    return mayReview(session.account) ? listPage(c, config) : notAllowed(c, config);
  });

  // "This link works".
  app.post(BROKEN_LINKS_PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    if (!mayReview(session.account)) return notAllowed(c, config);
    const form = await c.req.parseBody();
    if (!csrfMatches(session, form.csrf))
      return listPage(c, config, 403, [
        'Your session changed while this page was open, so nothing happened. Press the button again.',
      ]);
    const outcome = await new D1ExternalLinks(c.env.DB).dismiss(field(form.works), {
      actorId: session.account.id,
      region: requestRegion(c),
      now: new Date(),
      newId: () => crypto.randomUUID(),
    });
    if (outcome === 'not-reviewer') return notAllowed(c, config, { withMenu: false });
    // If the link had left the list already, that is what the person wanted.
    return c.redirect(BROKEN_LINKS_PATH, 303);
  });
}

async function listPage(
  c: AppCtx,
  config: GazetteerConfig,
  status: 200 | 403 = 200,
  errors: readonly string[] = [],
) {
  const [ctx, links] = await Promise.all([
    appContext(c, config),
    new D1ExternalLinks(c.env.DB).listBroken(LINKS_SHOWN + 1),
  ]);
  const view = {
    links: links.slice(0, LINKS_SHOWN),
    hasMore: links.length > LINKS_SHOWN,
    errors,
  };
  return page(c, renderBrokenLinks(ctx, view), status);
}

async function notAllowed(c: AppCtx, config: GazetteerConfig, options?: { withMenu: boolean }) {
  return page(
    c,
    renderMessage(await appContext(c, config, options), {
      title: 'Only trusted editors can see the broken links',
      path: c.req.path,
      paragraphs: ['If you find a link that doesn’t work, edit the page and change it.'],
    }),
    403,
  );
}
