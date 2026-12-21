import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readerScriptEntryPath } from '../src/index.js';

/**
 * Every page loads the reader script, so it has a size budget (decision 0009). The number
 * is the compressed size, which is what readers download. Raise it only on purpose: a
 * large feature belongs in its own script, loaded only by the pages that need it.
 */
const BUDGET_BYTES = 4 * 1024;

describe('the reader script', () => {
  it('stays within its size budget', async () => {
    const result = await build({
      entryPoints: [readerScriptEntryPath],
      bundle: true,
      minify: true,
      format: 'esm',
      target: 'es2022',
      write: false,
      legalComments: 'none',
    });
    const size = gzipSync(result.outputFiles[0]?.contents ?? new Uint8Array()).length;
    expect(size).toBeGreaterThan(0);
    expect(size, `${size} bytes compressed`).toBeLessThanOrEqual(BUDGET_BYTES);
  });
});
