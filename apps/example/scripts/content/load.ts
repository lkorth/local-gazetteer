import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { SourcePage } from './plan.js';

/**
 * Reads hand-written pages from a content directory. The path below the directory, without
 * `.md`, is the slug. A description page lives in a folder named for its prefix, for
 * example `areas/old-town.md`.
 */
export function loadContentDir(dir: string, prefix = ''): SourcePage[] {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  return entries.flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return loadContentDir(file, `${prefix}${entry.name}/`);
    if (!entry.name.endsWith('.md')) return [];
    return [{ slug: `${prefix}${entry.name.slice(0, -3)}`, source: readFileSync(file, 'utf8') }];
  });
}
