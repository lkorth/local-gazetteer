import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { editorScriptEntryPath } from '../src/index.js';

/**
 * Compressed, which is what a browser downloads. Only the pages of the editor load the script,
 * often on a phone. Most of it is the Markdown parser, which the list of references and the
 * hints need (decision 0036). Raise it only on purpose.
 */
const BUDGET_BYTES = 44 * 1024;

describe('the editor script', () => {
  it('stays within its size budget', async () => {
    const result = await build({
      entryPoints: [editorScriptEntryPath],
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
