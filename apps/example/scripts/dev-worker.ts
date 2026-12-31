/**
 * The Worker of `pnpm dev`: the site's own Worker, with two things for the person who works on it.
 * Each time wrangler reloads it, it renders every stored page again, so that a change to a
 * template, the theme or a script shows. In Anytown, it also takes the pages of content/
 * (dev-content-worker.ts).
 *
 * It's never deployed, because `main` in wrangler.jsonc names src/worker.ts. It also does nothing
 * without `LOCAL_DEV` and the token that scripts/dev.ts makes up for each run.
 */
import type { Env } from '@local-gazetteer/server';
import { createPublishDeps, rebuildAll } from '@local-gazetteer/server';
import config from '../gazetteer.config.js';
import worker from '../src/worker.js';
import { contentRoute, saveContentPage } from './dev-content-worker.js';

export type DevEnv = Env & { DEV_TOKEN?: string };

export interface DevTools {
  /** Renders every page from the database. */
  rebuild: (env: DevEnv) => Promise<void>;
  /** Answers a request that isn't for the site, or gives null. Only Anytown has one. */
  route?: (request: Request, env: DevEnv) => Promise<Response | null>;
}

export function devWorker(inner: ExportedHandler<Env>, tools: DevTools): ExportedHandler<DevEnv> {
  // One render for each time wrangler loads this file.
  let rebuilt: Promise<void> | undefined;
  const serve = inner.fetch;
  if (!serve) throw new Error('the Worker has no fetch handler');
  return {
    ...inner,
    fetch: async (request, env, ctx) => {
      if (env.LOCAL_DEV !== 'true' || !env.DEV_TOKEN) return serve(request, env, ctx);
      rebuilt ??= tools
        .rebuild(env)
        .catch((error: unknown) => console.error('dev: rendering the pages failed', error));
      // A reader who gives up, by reloading say, must not stop the render.
      ctx.waitUntil(rebuilt);
      await rebuilt;

      return (await tools.route?.(request, env)) ?? serve(request, env, ctx);
    },
  };
}

const depsOf = (env: DevEnv) =>
  createPublishDeps(env, config, { origin: config.site.origin, cache: caches.default });

const tools: DevTools = {
  rebuild: async (env) => {
    const start = Date.now();
    console.log('dev: rendering every page again');
    const keys = await rebuildAll(await depsOf(env));
    console.log(`dev: rendered ${keys.length} files in ${(Date.now() - start) / 1000} s`);
  },
  // Only for Anytown.
  route: contentRoute(async (env, page) => saveContentPage(await depsOf(env), page)),
};

export default devWorker(worker, tools);
