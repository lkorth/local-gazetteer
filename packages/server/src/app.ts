import type { GazetteerConfig } from '@local-gazetteer/core';
import {
  REPORT_PATH,
  describedEntry,
  parsePageSource,
  pluralName,
  routesFor,
} from '@local-gazetteer/core';
import { NEW_PHOTO_PATH, renderEmptyListing, renderNotFound } from '@local-gazetteer/render';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { registerAccountAdminRoutes } from './account-admin-routes.js';
import { D1AccountRepository } from './accounts.js';
import { registerAuthRoutes } from './auth-routes.js';
import { registerBasemapRoute } from './basemap-route.js';
import { SLUG_PARAM } from './slug-param.js';
import { D1VocabularyRepository } from './vocabulary-repository.js';
import { D1PageRepository } from './d1-repository.js';
import { createPublishDeps, loadAssets } from './deps.js';
import { registerBrokenLinkRoutes } from './broken-link-routes.js';
import { edgeCache, registerEditRoutes } from './edit-routes.js';
import { answerFailure } from './failure.js';
import { editGate, readGate } from './geo-gate.js';
import { registerOwnAccountRoutes } from './own-account-routes.js';
import { registerPasskeyRoutes } from './passkey-routes.js';
import { registerPageProtectionRoutes } from './page-protection-routes.js';
import { registerHiddenVersionRoutes } from './hidden-version-routes.js';
import { registerPhotoCorrectionRoutes } from './photo-correction-routes.js';
import { registerPhotoRoutes } from './photo-routes.js';
import { registerAnswerRoutes } from './answer-routes.js';
import { registerQuestionRoutes } from './question-routes.js';
import { submitRevision } from './publish.js';
import { loadPublished } from './revision-text.js';
import { submitWithinLimit } from './rate-limiter.js';
import { R2HtmlStore } from './r2-html-store.js';
import { registerReportRoutes } from './report-routes.js';
import { registerReviewRoutes } from './review-routes.js';
import { askOthersNotToIndex, registerRobotsRoute } from './search-engines.js';
import { registerSearchRoutes } from './search-routes.js';
import { registerVocabularyRoutes } from './vocabulary-routes.js';
import { applySecurityHeaders } from './security-headers.js';
import { serveStatic } from './serve.js';
import { registerSiteRebuildRoutes } from './site-rebuild-routes.js';
import { registerSitemapRoute } from './sitemap-route.js';
import type { AppCtx, AppEnv, WorkerOptions } from './session.js';
import { loadSession, requireSameOrigin } from './session.js';

/** Largest request body the write routes accept. A page source has at most `MAX_SOURCE_BYTES`, and its form can take three times as much. */
const MAX_BODY_BYTES = 1024 * 1024;

const limitBody = bodyLimit({
  maxSize: MAX_BODY_BYTES,
  onError: (c) => c.text('The request is too large.', 413, { 'cache-control': 'no-store' }),
});

export function createApp(config: GazetteerConfig, options: WorkerOptions = {}) {
  const app = new Hono<AppEnv>();
  const routes = routesFor(config);

  app.use(async (c, next) => {
    await next();
    // Responses from the cache or storage can have immutable headers, so copy them.
    c.res = new Response(c.res.body, c.res);
    applySecurityHeaders(c.res.headers, new URL(c.req.url));
  });

  app.use(askOthersNotToIndex(config));

  // Routes that read the session or change state. Reading pages never look at cookies.
  // In Hono, `/edit/*` matches `/edit` too, so each path is here once.
  for (const path of [
    '/login/*',
    '/logout',
    '/account/*',
    '/edit/*',
    '/admin/*',
    `${REPORT_PATH}/*`,
    '/api/pages/*',
  ]) {
    // Redirects too, because where they lead depends on the visitor.
    app.use(path, async (c, next) => {
      await next();
      c.header('cache-control', 'no-store');
    });
    app.use(path, requireSameOrigin);
    // An upload is larger. Its route reads the body in parts, and has a limit of its own.
    app.use(path, (c, next) => (c.req.path === NEW_PHOTO_PATH ? next() : limitBody(c, next)));
    app.use(path, loadSession);
  }

  // The limits by location (decision 0028). They cover every route below, so a new one is behind
  // them without doing anything for it. Only what they need stands above.
  app.use(readGate(config));
  app.use(editGate(config));

  // API answers depend on who asks and when, so caches never keep them.
  app.use('/api/*', async (c, next) => {
    await next();
    c.res.headers.set('cache-control', 'no-store');
  });

  app.get('/api/health', (c) => c.json({ ok: true }));

  // The headless API. The editor (M2) reads page sources here.
  app.get(`/api/pages/${SLUG_PARAM}`, async (c) => {
    const repo = new D1PageRepository(c.env.DB);
    const published = await loadPublished(repo, c.req.param('slug'));
    if (!published) return c.json({ error: 'not_found' }, 404);
    const { page, source } = published;
    const vocabulary = await new D1VocabularyRepository(c.env.DB).load();
    const valid = source !== null && parsePageSource(source, config, vocabulary).ok;
    return c.json({ page, source, valid });
  });

  // The headless write API, for scripts and future editors. It uses the session cookie.
  // A cross-site form cannot send JSON, and requireSameOrigin checks the Origin header.
  app.post(`/api/pages/${SLUG_PARAM}/revisions`, async (c) => {
    const session = c.get('session');
    if (!session) return c.json({ error: 'not_signed_in' }, 401);
    if (!/^application\/json(?:\s*;|$)/i.test(c.req.header('content-type') ?? ''))
      return c.json({ error: 'json_required' }, 415);
    const body: unknown = await c.req.json().catch(() => null);
    const input = body as { source?: unknown; summary?: unknown; baseRevisionId?: unknown } | null;
    if (
      typeof input?.source !== 'string' ||
      (input.summary !== undefined && typeof input.summary !== 'string') ||
      (input.baseRevisionId !== null && typeof input.baseRevisionId !== 'string')
    )
      return c.json(
        {
          error: 'bad_request',
          message: 'Send source, an optional summary and baseRevisionId (null for a new page).',
        },
        400,
      );
    const accounts = new D1AccountRepository(c.env.DB);
    const edit = {
      slug: c.req.param('slug'),
      source: input.source,
      summary: typeof input.summary === 'string' ? input.summary : '',
      baseRevisionId: input.baseRevisionId,
    };
    const result = await submitWithinLimit(c.env.DB, session.account, async () =>
      submitRevision(
        await createPublishDeps(c.env, config, {
          origin: config.site.origin,
          cache: edgeCache(),
          waitUntil: (promise) => c.executionCtx.waitUntil(promise),
        }),
        { ...edit, author: await accounts.standing(session.account) },
      ),
    );
    if ('retryAfter' in result)
      return c.json({ error: 'rate_limited', message: result.errors.join(' ') }, 429, {
        'retry-after': String(result.retryAfter),
      });
    if (!result.ok) return c.json(result, result.conflict ? 409 : 422);
    if (result.status === 'published')
      await accounts.recordPublishedEdit(session.account.id, config.moderation);
    return c.json(result, result.status === 'published' ? 200 : 202);
  });

  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  registerRobotsRoute(app, config);
  registerSitemapRoute(app, config);
  registerAuthRoutes(app, config, options);
  registerOwnAccountRoutes(app, config);
  registerPasskeyRoutes(app, config, options);
  registerEditRoutes(app, config);
  registerReviewRoutes(app, config);
  registerReportRoutes(app, config);
  registerBrokenLinkRoutes(app, config);
  registerPageProtectionRoutes(app, config);
  registerHiddenVersionRoutes(app, config);
  registerSearchRoutes(app, config);
  registerVocabularyRoutes(app, config);
  registerAccountAdminRoutes(app, config, options);
  registerSiteRebuildRoutes(app, config);
  registerBasemapRoute(app, config);
  registerPhotoRoutes(app, config);
  registerPhotoCorrectionRoutes(app, config);
  registerQuestionRoutes(app, config);
  registerAnswerRoutes(app, config);

  app.get('*', async (c) => {
    const url = new URL(c.req.url);
    // Redirect only to the canonical path of a known kind of page. Never echo the request
    // path back: `//evil.example/` would become a redirect to another site.
    // The canonical path also covers a former area path.
    const target = routes.targetFromPath(url.pathname);
    if (target && routes.targetPath(target) !== url.pathname) {
      return c.redirect(`${routes.targetPath(target)}${url.search}`, 301);
    }
    const response = await serveStatic(c.req.raw, {
      routes,
      cacheOrigin: config.site.origin,
      html: new R2HtmlStore(c.env.CONTENT),
      cache: typeof caches === 'undefined' ? null : caches.default,
      waitUntil: (promise) => c.executionCtx.waitUntil(promise),
    });
    if (response) return response;
    return notFoundPage(c);
  });

  // Reading pages is GET and HEAD only. Editing goes through /api.
  app.all('*', (c) =>
    c.json({ error: 'method_not_allowed' }, 405, {
      allow: 'GET, HEAD',
      'cache-control': 'no-store',
    }),
  );

  /** The 404 page. Where a page could live, it offers to create it, so red links lead somewhere. */
  async function notFoundPage(c: AppCtx) {
    const path = new URL(c.req.url).pathname;
    const target = routes.targetFromPath(path);
    const assets = await loadAssets(c.env);
    // An entry with no pages has no listing yet, and wiki links can lead to it.
    const storageSlug = target && routes.descriptionSlugOf(target);
    if (storageSlug) {
      const vocabulary = await new D1VocabularyRepository(c.env.DB).load();
      const described = describedEntry(vocabulary, storageSlug);
      if (described) {
        const { entry, kind } = described;
        const name = kind === 'area' || kind === 'tag' ? entry.name : pluralName(entry);
        return c.html(
          renderEmptyListing({ config, assets, vocabulary }, path, { name, storageSlug }),
          404,
          { 'cache-control': 'no-store' },
        );
      }
    }
    return c.html(
      renderNotFound({ config, assets }, path, target?.kind === 'page' ? target.slug : undefined),
      404,
      { 'cache-control': 'no-store' },
    );
  }
  app.notFound((c) => notFoundPage(c));

  app.onError((error, c) => answerFailure(c, config, error));

  return app;
}
