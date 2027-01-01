import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const headers = readFileSync(path.join(import.meta.dirname, '..', 'public', '_headers'), 'utf8');

/** The headers that the rules of `_headers` give a path. A `*` stands for any text. */
function headersOf(file: string): string[] {
  let applies = false;
  return headers.split('\n').flatMap((line) => {
    if (line.startsWith('/')) {
      const [start = '', end] = line.trim().split('*');
      applies = end === undefined ? file === start : file.startsWith(start) && file.endsWith(end);
    } else if (applies && line.startsWith('  ')) return [line.trim()];
    return [];
  });
}

const POLICY = "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox";

describe('public/_headers', () => {
  it.each([
    '/assets/icon-0123abcd.svg',
    '/assets/theme-old-map-0123abcd.svg',
    '/assets/logo-0123abcd.svg',
    '/assets/logo-dark-0123abcd.svg',
  ])('lets %s run nothing when it is opened on its own', (file) => {
    expect(headersOf(file)).toContain(POLICY);
    // Two rules that set the same header would join their values.
    expect(headersOf(file).filter((h) => h.startsWith('Cache-Control'))).toHaveLength(1);
  });

  it('lets browsers keep every hashed script', () => {
    for (const name of ['reader', 'editor', 'visual', 'map', 'passkeys'])
      expect(headersOf(`/assets/${name}-0123abcd.js`), name).toContain(
        'Cache-Control: public, max-age=31536000, immutable',
      );
  });

  it('sends the policy with no other file', () => {
    for (const path of ['/assets/theme-0123abcd.css', '/assets/reader-0123abcd.js', '/favicon.ico'])
      expect(headersOf(path), path).not.toContain(POLICY);
  });
});
