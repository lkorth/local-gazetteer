import type { GazetteerConfig } from '@local-gazetteer/core';
import { validateConfig } from '@local-gazetteer/core';
import { createApp } from './app.js';
import type { Env } from './env.js';

export type { Env } from './env.js';
export { createApp } from './app.js';
export { D1PageRepository, D1UserRepository } from './d1-repository.js';
export { R2HtmlStore } from './r2-html-store.js';
export { CloudflareApiPurger, CompositePurger, LocalCachePurger } from './purge.js';
export { createPublishDeps, createPurger, loadAssets } from './deps.js';
export { rebuildAll, renderTarget, submitRevision, syncAreaPages } from './publish.js';
export type {
  AreaSyncResult,
  PublishDeps,
  RevisionInput,
  RevisionOptions,
  RevisionResult,
} from './publish.js';

/** Creates the Worker for an instance. Fails fast if the instance config is invalid. */
export function createWorker(config: GazetteerConfig): ExportedHandler<Env> {
  const problems = validateConfig(config);
  if (problems.length) throw new Error(`Invalid gazetteer config:\n- ${problems.join('\n- ')}`);
  const app = createApp(config);
  return { fetch: (request, env, ctx) => app.fetch(request, env, ctx) };
}
