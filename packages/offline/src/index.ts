import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { OFFLINE_WORKER_PATH } from './shared.js';

export * from './shared.js';

/** Builds the service worker, for the asset build of an instance (decision 0014). */
export async function buildOfflineWorker(): Promise<{ file: string; content: string }> {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('./worker.ts', import.meta.url).href)],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'es2022',
    write: false,
    legalComments: 'none',
  });
  return {
    file: OFFLINE_WORKER_PATH.replace('/assets/', ''),
    content: result.outputFiles[0]?.text ?? '',
  };
}
