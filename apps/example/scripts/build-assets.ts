/**
 * Copies the theme stylesheet into public/assets with a content hash in its name, and writes
 * the manifest the Worker reads. A new hash means a new URL, so browsers and the edge never
 * serve a stale stylesheet. Pages must be re-rendered to pick up the new URL (`pnpm seed`
 * locally, or the rebuild job in production).
 */
import { fnv1a } from '@local-gazetteer/core';
import { themeStylesheetPath } from '@local-gazetteer/theme-default';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const outDir = path.join(import.meta.dirname, '..', 'public', 'assets');
const css = readFileSync(themeStylesheetPath, 'utf8');
const fileName = `theme-${fnv1a(css)}.css`;

mkdirSync(outDir, { recursive: true });
for (const old of readdirSync(outDir)) rmSync(path.join(outDir, old));
writeFileSync(path.join(outDir, fileName), css);
writeFileSync(
  path.join(outDir, 'manifest.json'),
  `${JSON.stringify({ stylesheets: [`/assets/${fileName}`] }, null, 2)}\n`,
);
console.log(`assets: wrote /assets/${fileName}`);
