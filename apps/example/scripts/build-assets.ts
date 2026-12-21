/**
 * Builds the files under public/assets, each with a content hash in its name, and writes the
 * manifest the Worker reads:
 *
 * - the theme stylesheet, copied
 * - the editor script, bundled and minified from @local-gazetteer/editor
 *
 * A new hash means a new URL, so browsers and the edge never serve a stale file. Pages must
 * be re-rendered to pick up a new stylesheet URL (`pnpm seed` locally, or the rebuild job
 * in production). The editor's pages are dynamic, so they pick up a new script at once.
 */
import { fnv1a } from '@local-gazetteer/core';
import { editorScriptEntryPath } from '@local-gazetteer/editor';
import { themeStylesheetPath } from '@local-gazetteer/theme-default';
import { build } from 'esbuild';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const outDir = path.join(import.meta.dirname, '..', 'public', 'assets');
const css = readFileSync(themeStylesheetPath, 'utf8');
const cssName = `theme-${fnv1a(css)}.css`;

const bundle = await build({
  entryPoints: [editorScriptEntryPath],
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  write: false,
  legalComments: 'none',
});
const js = bundle.outputFiles[0]?.text ?? '';
const jsName = `editor-${fnv1a(js)}.js`;

mkdirSync(outDir, { recursive: true });
for (const old of readdirSync(outDir)) rmSync(path.join(outDir, old));
writeFileSync(path.join(outDir, cssName), css);
writeFileSync(path.join(outDir, jsName), js);
writeFileSync(
  path.join(outDir, 'manifest.json'),
  `${JSON.stringify({ stylesheets: [`/assets/${cssName}`], editorScript: `/assets/${jsName}` }, null, 2)}\n`,
);
console.log(`assets: wrote /assets/${cssName} and /assets/${jsName}`);
