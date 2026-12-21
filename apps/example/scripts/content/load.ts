import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { SourcePage } from './plan.js';

/** Reads hand-written pages from a content directory. The file name is the slug. */
export function loadContentDir(dir: string): SourcePage[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) => ({
      slug: file.slice(0, -3),
      source: readFileSync(path.join(dir, file), 'utf8'),
    }));
}
