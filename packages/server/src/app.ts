import type { GazetteerConfig } from '@local-gazetteer/core';
import { parsePageSource, routesFor } from '@local-gazetteer/core';
import { renderNotFound } from '@local-gazetteer/render';
import { Hono } from 'hono';
import { D1PageRepository } from './d1-repository.js';
import { loadAssets } from './deps.js';
import type { Env } from './env.js';
import { R2HtmlStore } from './r2-html-store.js';
import { applySecurityHeaders } from './security-headers.js';
import { serveStatic } from './serve.js';

export function createApp(config: GazetteerConfig) {
  const app = new Hono<{ Bindings: Env }>();
  const routes = routesFor(config);

  app.use(async (c, next) => {
    await next();
    // Responses from the cache or storage can have immutable headers, so copy them.
    c.res = new Response(c.res.body, c.res);
    applySecurityHeaders(c.res.headers);
  });

  // API answers depend on who asks and when, so caches never keep them.
  app.use('/api/*', async (c, next) => {
    await next();
    c.res.headers.set('cache-control', 'no-store');
  });

  app.get('/api/health', (c) => c.json({ ok: true }));

  // The headless API. The editor (M2) reads page sources here.
  app.get('/api/pages/:slug', async (c) => {
    const repo = new D1PageRepository(c.env.DB);
    const page = await repo.getPage(c.req.param('slug'));
    if (!page) return c.json({ error: 'not_found' }, 404);
    const revision = await repo.getRevision(page.currentRevisionId);
    const valid = revision ? parsePageSource(revision.source, config).ok : false;
    return c.json({ page, source: revision?.source ?? null, valid });
  });

  app.post('/api/pages/:slug/revisions', (c) =>
    c.json({ error: 'not_implemented', message: 'Editing arrives in milestone M2.' }, 501),
  );

  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  app.get('*', async (c) => {
    const url = new URL(c.req.url);
    // Redirect only to the canonical path of a known kind of page. Never echo the request
    // path back: `//evil.example/` would become a redirect to another site.
    // The canonical path also covers a former area path and an area's slug at the root.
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
    const assets = await loadAssets(c.env);
    return c.html(renderNotFound({ config, assets }, url.pathname), 404, {
      'cache-control': 'no-store',
    });
  });

  // Reading pages is GET and HEAD only. Editing goes through /api.
  app.all('*', (c) =>
    c.json({ error: 'method_not_allowed' }, 405, {
      allow: 'GET, HEAD',
      'cache-control': 'no-store',
    }),
  );

  app.onError((error, c) => {
    console.error('unhandled error', error);
    return c.json({ error: 'internal_error' }, 500, { 'cache-control': 'no-store' });
  });

  return app;
}
