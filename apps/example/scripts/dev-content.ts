/**
 * The part of `pnpm dev` that saves a changed file of content/ as an edit of its page. It's only for
 * Anytown, because `pnpm reset` starts it from its files again and again. A real site has its pages
 * in the database from the first import on, so an instance doesn't copy this file.
 */
import { existsSync, watch } from 'node:fs';
import path from 'node:path';
import { loadContentDir } from './content/load.js';
import type { SourcePage } from './content/plan.js';
import { CONTENT_PATH, TOKEN_HEADER } from './dev-protocol.js';
import { settled } from './dev-watch.js';
import { appRoot } from './state.js';

/** `server` gives the address of the running server, or undefined before it listens. */
export function watchContent(server: () => string | undefined, token: string): void {
  const content = path.join(appRoot, 'content');
  if (!existsSync(content)) return;
  const seen = new Map<string, string>();
  changedPages(seen, loadContentDir(content));
  const saveContent = settled(async () => {
    const origin = server();
    if (!origin) return;
    for (const page of changedPages(seen, loadContentDir(content))) {
      const response = await fetch(`${origin}${CONTENT_PATH}`, {
        method: 'POST',
        headers: { [TOKEN_HEADER]: token },
        body: JSON.stringify(page),
      });
      // The text of a crash is a whole page, and wrangler has printed the error already.
      const answer = response.ok ? await response.text() : `not saved (${response.status})`;
      console.log(`dev: content/${page.slug}.md ${answer}`);
    }
  });
  watch(content, { recursive: true }, saveContent);
}

/**
 * The pages that are new or have another text than in `seen`, which it brings up to date. A
 * removed file changes nothing, because the engine never deletes a page.
 */
export function changedPages(
  seen: Map<string, string>,
  pages: readonly SourcePage[],
): SourcePage[] {
  const changed = pages.filter((page) => seen.get(page.slug) !== page.source);
  for (const page of changed) seen.set(page.slug, page.source);
  return changed;
}
