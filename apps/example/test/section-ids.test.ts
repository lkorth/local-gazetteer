import { fnv1a } from '@local-gazetteer/core';
import { buildMapScripts } from '@local-gazetteer/map';
import { readerScriptEntryPath } from '@local-gazetteer/reader';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

/**
 * An element with an id is a property of `window`, if the browser has none with this name. So a
 * heading such as "Process" must not answer a script that asks whether there is a `process`. Names
 * with a capital letter or another sign are safe, because no id of a section has one.
 */
const IN_EVERY_BROWSER = new Set([
  'console',
  'document',
  'history',
  'location',
  'navigator',
  'origin',
  'parent',
  'window',
]);
/** MapLibre asks for this one only inside of a worker, where no heading is. */
const IN_A_WORKER = 'worker';

it('no script on a page for readers looks for a name that a heading could have', async () => {
  const reader = await build({
    entryPoints: [readerScriptEntryPath],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    write: false,
  });
  const map = await buildMapScripts(fnv1a);
  // The worker has no document, so no heading can reach it.
  const files = map.files.filter(({ file }) => !file.startsWith('map-worker'));
  const scripts = [reader.outputFiles[0]?.text ?? '', ...files.map(({ content }) => content)];
  expect(scripts).toHaveLength(3);
  for (const script of scripts) {
    const names = [
      // Shorter names are the ones that the minifier gave.
      ...script.matchAll(/\btypeof ([a-z][a-z0-9]{3,})\b(?!\.)/g),
      ...script.matchAll(/\b(?:window|globalThis|self)\??\.([a-z0-9]+)\b/g),
      ...script.matchAll(/\b(?:window|globalThis|self)(?:\?\.)?\[["'`]([a-z0-9-]+)["'`]\]/g),
      ...script.matchAll(/["'`]([a-z0-9]+)["'`] ?in (?:window|globalThis|self)\b/g),
    ].map((match) => match[1] ?? '');
    expect(
      names.filter(
        (name) => name !== 'this' && name !== IN_A_WORKER && !IN_EVERY_BROWSER.has(name),
      ),
    ).toEqual([]);
  }
});
