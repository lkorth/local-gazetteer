import type { GazetteerConfig } from '@local-gazetteer/core';
import type { UpdatePagesView } from '@local-gazetteer/render';
import { UPDATE_PATH, renderMessage, renderUpdatePages } from '@local-gazetteer/render';
import type { Hono } from 'hono';
import { mayRebuildSite } from './accounts.js';
import { field } from './auth-routes.js';
import { createPublishDeps, readAssets } from './deps.js';
import { edgeCache } from './edit-routes.js';
import { isPrivacyPageMissing } from './privacy-page.js';
import { unreachablePages } from './publish.js';
import { D1RenderQueue } from './render-queue.js';
import type { AppCtx, AppEnv } from './session.js';
import { appContext, csrfMatches, page, redirectToSignIn, requestRegion } from './session.js';
import {
  D1SiteRebuild,
  REBUILD_TIME_AFTER_PRESS,
  continueRebuild,
  currentLook,
  lookOf,
  siteUpdateOf,
} from './site-rebuild.js';

/** The page where an admin has every page rendered again (decision 0033). */
export function registerSiteRebuildRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  app.get(UPDATE_PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    return mayRebuildSite(session.account) ? updatePage(c, config) : notAllowed(c, config);
  });

  app.post(UPDATE_PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    if (!mayRebuildSite(session.account)) return notAllowed(c, config);
    const form = await c.req.parseBody();
    if (!csrfMatches(session, form.csrf))
      return updatePage(c, config, 403, {
        errors: [
          'Your session changed while this page was open, so nothing happened. Press the button again.',
        ],
      });
    const assets = await readAssets(c.env);
    if (!assets)
      return updatePage(c, config, 503, {
        errors: [
          'The site couldn’t load its design just now, so nothing happened. Wait a minute, then press the button again.',
        ],
      });
    const deps = await createPublishDeps(c.env, config, {
      assets,
      origin: config.site.origin,
      cache: edgeCache(),
    });
    const unreachable = await unreachablePages(deps);
    if (unreachable.length) return updatePage(c, config, 422, { unreachable });
    const outcome = await new D1SiteRebuild(c.env.DB).start(field(form.run), {
      actorId: session.account.id,
      region: requestRegion(c),
      look: lookOf(config, deps.assets),
      now: deps.now(),
      newId: deps.newId,
    });
    if (outcome === 'not-admin') return notAllowed(c, config, { withMenu: false });
    // A small site is done after this. The scheduled job does the rest of a large one.
    if (outcome === 'started')
      c.executionCtx.waitUntil(
        continueRebuild(c.env.DB, deps, { time: REBUILD_TIME_AFTER_PRESS }).catch(
          (error: unknown) => console.error('the rebuild stopped, and the next job goes on', error),
        ),
      );
    return c.redirect(UPDATE_PATH, 303);
  });
}

async function updatePage(
  c: AppCtx,
  config: GazetteerConfig,
  status: 200 | 403 | 422 | 503 = 200,
  problems: Pick<UpdatePagesView, 'errors' | 'unreachable'> = {},
) {
  const [ctx, update, waiting, lacksPrivacyPage] = await Promise.all([
    appContext(c, config),
    siteUpdateOf(c.env.DB, await currentLook(c.env, config)),
    new D1RenderQueue(c.env.DB).count(new Date(), { rebuild: true }),
    isPrivacyPageMissing(c.env.DB, config),
  ]);
  return page(
    c,
    renderUpdatePages(ctx, { update, waiting, lacksPrivacyPage, ...problems }),
    status,
  );
}

async function notAllowed(c: AppCtx, config: GazetteerConfig, options?: { withMenu: boolean }) {
  return page(
    c,
    renderMessage(await appContext(c, config, options), {
      title: 'Only admins can update all pages',
      path: c.req.path,
      paragraphs: ['If the site looks wrong or out of date, tell an admin.'],
    }),
    403,
  );
}
