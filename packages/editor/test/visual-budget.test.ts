import { fnv1a } from '@local-gazetteer/core';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildVisualScript } from '../src/index.js';

/**
 * Compressed, which is what a browser downloads. Everyone who opens an editor loads it, often on a
 * phone, unless they chose Markdown. Most of it is ProseMirror, Milkdown and the Markdown parser
 * (decision 0037). Raise it only on purpose.
 */
const BUDGET_BYTES = 180 * 1024;

describe('the visual editor', () => {
  it('stays within its size budget, and names its libraries', async () => {
    const { file, content } = await buildVisualScript(fnv1a);
    expect(file).toMatch(/^visual-[0-9a-f]+\.js$/);
    expect(content).toMatch(/^\/\*! Contains Milkdown/);
    const size = gzipSync(content).length;
    expect(size, `${size} bytes compressed`).toBeLessThanOrEqual(BUDGET_BYTES);
  });

  it('evaluates no text as code, which the policy of the site refuses', async () => {
    const { content } = await buildVisualScript(fnv1a);
    expect(content).not.toMatch(/\bnew Function\(|[^.\w]eval\(/);
  });
});
