/**
 * Builds the files under public/assets and writes the manifest the Worker reads. Each file has
 * a content hash in its name, except the service worker:
 *
 * - the stylesheet of the theme in gazetteer.theme.ts, with the new names of its files
 * - the fonts and pictures of the theme, and its logo, copied
 * - the icons of theme/, or the engine's. favicon.ico goes to public/, under its own name.
 * - the reader script, bundled and minified from @local-gazetteer/reader
 * - the editor script, bundled and minified from @local-gazetteer/editor
 * - the visual editor, which the editor script loads, also from @local-gazetteer/editor
 * - the map scripts, from @local-gazetteer/map
 * - the script for passkeys, from @local-gazetteer/passkeys
 * - the service worker for reading offline, from @local-gazetteer/offline. The browser looks for
 *   a new version at the address it knows, so the name never changes (decision 0014).
 *
 * A new hash means a new URL, so browsers and the edge never serve a stale file. Pages must
 * be re-rendered to pick up a new stylesheet or reader script URL (`pnpm dev` does that
 * locally, and the rebuild job in production). The editor's pages are dynamic, so they pick up a new
 * editor script at once.
 */
import { fnv1a } from '@local-gazetteer/core';
import { buildVisualScript, editorScriptEntryPath } from '@local-gazetteer/editor';
import { buildMapScripts } from '@local-gazetteer/map';
import { buildOfflineWorker } from '@local-gazetteer/offline';
import { buildPasskeyScript } from '@local-gazetteer/passkeys';
import { readerScriptEntryPath } from '@local-gazetteer/reader';
import { buildIcons, buildTheme } from '@local-gazetteer/theme-default';
import { build } from 'esbuild';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import themeConfig from '../gazetteer.theme.js';

const outDir = path.join(import.meta.dirname, '..', 'public', 'assets');
const theme = buildTheme(fnv1a, themeConfig);
const icons = buildIcons(fnv1a, new URL('../theme/', import.meta.url));

/** Bundles one browser script and names it after its content. */
async function bundleScript(entry: string, name: string): Promise<{ file: string; js: string }> {
  const bundle = await build({
    entryPoints: [entry],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    write: false,
    legalComments: 'none',
  });
  const js = bundle.outputFiles[0]?.text ?? '';
  return { file: `${name}-${fnv1a(js)}.js`, js };
}

const scripts = {
  readerScript: await bundleScript(readerScriptEntryPath, 'reader'),
  editorScript: await bundleScript(editorScriptEntryPath, 'editor'),
};

const mapScripts = await buildMapScripts(fnv1a);
const visualScript = await buildVisualScript(fnv1a);
const passkeyScript = await buildPasskeyScript(fnv1a);
const offlineWorker = await buildOfflineWorker();

/**
 * Leaves a file alone that has this content already. `wrangler dev` reloads the site for every
 * write, and `pnpm dev` runs this again for changes that don't touch any asset.
 */
function write(file: string, content: string | Uint8Array): void {
  const target = path.join(outDir, file);
  try {
    if (readFileSync(target).equals(Buffer.from(content))) return;
  } catch {
    // A new file.
  }
  writeFileSync(target, content);
}

mkdirSync(outDir, { recursive: true });
const written = new Set(['manifest.json']);
for (const { file, content } of [
  theme.stylesheet,
  ...theme.files,
  icons.svg,
  icons.appleTouch,
  ...mapScripts.files,
  visualScript,
  passkeyScript,
  offlineWorker,
]) {
  written.add(file);
  write(file, content);
}
const manifest: Record<string, unknown> = {
  stylesheets: [`/assets/${theme.stylesheet.file}`],
  mapScript: `/assets/${mapScripts.start.file}`,
  visualScript: `/assets/${visualScript.file}`,
  passkeyScript: `/assets/${passkeyScript.file}`,
  icons: { svg: `/assets/${icons.svg.file}`, appleTouch: `/assets/${icons.appleTouch.file}` },
  themeColor: theme.themeColor,
  logo: theme.logo,
};
for (const [key, { file, js }] of Object.entries(scripts)) {
  written.add(file);
  write(file, js);
  manifest[key] = `/assets/${file}`;
}
write(path.join('..', 'favicon.ico'), icons.ico);
write('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
// Last, so that the manifest never names a file that is gone.
for (const old of readdirSync(outDir)) if (!written.has(old)) rmSync(path.join(outDir, old));
console.log(
  `assets: wrote /assets/${theme.stylesheet.file}, ${[
    ...Object.values(scripts),
    visualScript,
    mapScripts.start,
    passkeyScript,
  ]
    .map((s) => `/assets/${s.file}`)
    .join(', ')}`,
);
console.log(`assets: the icons are the ${icons.source}'s`);
