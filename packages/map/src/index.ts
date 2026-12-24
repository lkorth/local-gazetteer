import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export interface MapScript {
  /** The name under /assets, with a hash of the content. */
  file: string;
  content: string;
}

export interface MapScripts {
  /** The script that pages load: `mapScript` in the asset manifest. */
  start: MapScript;
  /** Every file to write, `start` too. */
  files: MapScript[];
}

/** The licenses of the bundled libraries ask for this notice. */
const NOTICE = `/*!
 * Contains MapLibre GL JS, copyright MapLibre contributors, and PMTiles, copyright Protomaps LLC,
 * both under the BSD 3-Clause license, and libraries that they use.
 * https://github.com/maplibre/maplibre-gl-js/blob/main/LICENSE.txt
 * https://github.com/protomaps/PMTiles/blob/main/LICENSE
 */`;

/**
 * Builds the scripts of the map, for the asset build of an instance (decision 0013):
 *
 * - `map`, the small script that a page loads. It loads the next one if the browser can draw.
 * - `map-library`, which draws the map. It starts the worker.
 * - `map-worker`, the worker of MapLibre, as it comes.
 *
 * Each script holds the hashed name of the next one, so a change to any of them gives the
 * first one a new name too.
 */
export async function buildMapScripts(hash: (content: string) => string): Promise<MapScripts> {
  const named = (name: string, content: string): MapScript => ({
    file: `${name}-${hash(content)}.js`,
    content,
  });
  const require = createRequire(import.meta.url);
  const worker = named(
    'map-worker',
    readFileSync(require.resolve('maplibre-gl/dist/maplibre-gl-worker.mjs'), 'utf8').replace(
      /\n\/\/# sourceMappingURL=.*\s*$/,
      '\n',
    ),
  );
  const library = named(
    'map-library',
    await bundle('./map.ts', { MAP_WORKER_URL: `/assets/${worker.file}` }, NOTICE),
  );
  const start = named(
    'map',
    await bundle('./start.ts', { MAP_LIBRARY_URL: `/assets/${library.file}` }),
  );
  return { start, files: [start, library, worker] };
}

async function bundle(entry: string, urls: Record<string, string>, banner = ''): Promise<string> {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url).href)],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    write: false,
    legalComments: 'none',
    banner: { js: banner },
    define: Object.fromEntries(Object.entries(urls).map(([k, url]) => [k, JSON.stringify(url)])),
    external: ['/assets/*'],
  });
  return result.outputFiles[0]?.text ?? '';
}
