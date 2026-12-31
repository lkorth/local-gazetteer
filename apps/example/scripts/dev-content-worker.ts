/**
 * Takes the pages that scripts/dev-content.ts reads from content/, and saves them as edits. Only for
 * Anytown, so an instance doesn't copy this file.
 */
import type { PublishDeps } from '@local-gazetteer/server';
import { submitRevision } from '@local-gazetteer/server';
import type { SourcePage } from './content/plan.js';
import { SEED_USERS } from './content/users.js';
import { CONTENT_PATH, TOKEN_HEADER } from './dev-protocol.js';
import type { DevEnv, DevTools } from './dev-worker.js';

/** `save` returns what to print. Only the holder of the token of this run gets that far. */
export function contentRoute(
  save: (env: DevEnv, page: SourcePage) => Promise<string>,
): NonNullable<DevTools['route']> {
  return async (request, env) => {
    if (new URL(request.url).pathname !== CONTENT_PATH) return null;
    if (request.method !== 'POST' || request.headers.get(TOKEN_HEADER) !== env.DEV_TOKEN)
      return new Response('Not found', { status: 404 });
    return new Response(await save(env, await request.json<SourcePage>()));
  };
}

/** Saves a page in the name of the seed's admin. */
export async function saveContentPage(
  deps: PublishDeps,
  { slug, source }: SourcePage,
): Promise<string> {
  const admin = SEED_USERS.find((user) => user.trustLevel === 'admin');
  if (!admin) return 'not saved: the seed has no admin';
  const result = await submitRevision(deps, {
    slug,
    source,
    summary: `Changed in content/${slug}.md`,
    author: { id: admin.id, trustLevel: 'admin', publishedEditCount: 0, status: 'active' },
  });
  if (!result.ok) return `not saved: ${result.errors.join('; ')}`;
  return result.status === 'published' ? 'saved' : 'waiting for review';
}
