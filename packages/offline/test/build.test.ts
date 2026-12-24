import { gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { OFFLINE_WORKER_PATH, buildOfflineWorker } from '../src/index.js';

/** Compressed. Every reader downloads the service worker once per release (decision 0014). */
const BUDGET_BYTES = 3 * 1024;

it('the service worker is one classic script within its size budget', async () => {
  const { file, content } = await buildOfflineWorker();
  expect(`/assets/${file}`).toBe(OFFLINE_WORKER_PATH);
  // Older browsers refuse a service worker that is a module.
  expect(content).not.toMatch(/^(?:import|export)\b/m);
  const size = gzipSync(content).length;
  expect(size, `${size} bytes compressed`).toBeLessThanOrEqual(BUDGET_BYTES);
});
