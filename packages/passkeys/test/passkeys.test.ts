import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildPasskeyScript } from '../src/index.js';
import { ServerProblem, problemMessage, readOptions } from '../src/messages.js';

/**
 * Compressed, which is what a browser downloads. Only the pages that use, add or offer a passkey
 * load the script. Most of it is the library, so raise this only for a new version of it.
 */
const BUDGET_BYTES = 4 * 1024;

describe('the script', () => {
  it('stays within its size budget, and names itself after its content', async () => {
    const { file, content } = await buildPasskeyScript((text) => String(text.length));
    expect(file).toBe(`passkeys-${content.length}.js`);
    expect(content).toContain('copyright Matthew Miller');
    const size = gzipSync(content).length;
    expect(size, `${size} bytes compressed`).toBeLessThanOrEqual(BUDGET_BYTES);
  });
});

describe('readOptions', () => {
  const answer = (ok: boolean, body: string) => new Response(body, { status: ok ? 200 : 429 });

  it('returns the options', async () => {
    expect(await readOptions(answer(true, '{"challenge":"c"}'))).toEqual({ challenge: 'c' });
  });

  it('throws the words of the server', async () => {
    await expect(readOptions(answer(false, '{"message":"Wait."}'))).rejects.toThrow('Wait.');
  });

  it('has words of its own for an answer that is no JSON or has no message', async () => {
    for (const [ok, body] of [
      [true, '<!doctype html>'],
      [false, '<!doctype html>'],
      [false, '{"error":"internal_error"}'],
    ] as const)
      await expect(readOptions(answer(ok, body))).rejects.toThrow(/cannot use passkeys right now/);
  });
});

describe('problemMessage', () => {
  const failure = (name: string) => Object.assign(new Error('For developers'), { name });

  it('passes on what the server said', () => {
    expect(problemMessage(new ServerProblem('Wait.'), 'add')).toBe('Wait.');
  });

  it.each([
    ['NotAllowedError', 'sign-in', /^No passkey was used\. If you have none .* sign-in link/],
    ['AbortError', 'sign-in', /^No passkey was used/],
    ['SecurityError', 'sign-in', /could not use a passkey\. .* sign-in link/],
    ['TypeError', 'sign-in', /did not answer/],
    ['NotAllowedError', 'add', /^No passkey was added/],
    ['AbortError', 'add', /^No passkey was added/],
    ['InvalidStateError', 'add', /already has a passkey/],
    ['ConstraintError', 'add', /needs a screen lock or a PIN/],
    ['NotSupportedError', 'add', /cannot keep a passkey/],
    ['UnknownError', 'add', /could not add a passkey/],
  ] as const)('explains %s for %s', (name, ceremony, message) => {
    expect(problemMessage(failure(name), ceremony)).toMatch(message);
  });

  it('explains something that is no error', () => {
    expect(problemMessage('no', 'add')).toBe('This browser could not add a passkey.');
  });
});
