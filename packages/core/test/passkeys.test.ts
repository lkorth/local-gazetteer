import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PASSKEY_NAME,
  checkPasskeyName,
  isCounterPlausible,
  normalizePasskeyName,
  relyingPartyOf,
} from '../src/index.js';

describe('relyingPartyOf', () => {
  it.each([
    ['https://anytown.example', 'anytown.example'],
    ['https://wiki.anytown.example:8443', 'wiki.anytown.example'],
    ['http://localhost:8787', 'localhost'],
    ['http://wiki.localhost:8787', 'wiki.localhost'],
  ])('is the host name of %s', (origin, id) => {
    expect(relyingPartyOf(origin)).toEqual({ id, origin });
  });

  it.each([
    'http://anytown.example',
    'http://my-laptop.local:8787',
    'http://192.168.1.20:8787',
    'https://192.168.1.20',
    'http://127.0.0.1:8787',
    'https://[::1]:8787',
    'http://notlocalhost:8787',
  ])('is null for %s, where browsers have no passkeys', (origin) => {
    expect(relyingPartyOf(origin)).toBeNull();
  });
});

describe('the name of a passkey', () => {
  it('is trimmed, and has a default', () => {
    expect(normalizePasskeyName('  Work laptop ')).toBe('Work laptop');
    expect(normalizePasskeyName('   ')).toBe(DEFAULT_PASSKEY_NAME);
    expect(checkPasskeyName('')).toEqual([]);
  });

  it('is short and has only visible characters', () => {
    expect(checkPasskeyName('x'.repeat(40))).toEqual([]);
    expect(checkPasskeyName('x'.repeat(41))).toEqual([
      'the name of a passkey has at most 40 characters',
    ]);
    for (const name of ['a\nb', 'a\u200bb', 'a\u2028b'])
      expect(checkPasskeyName(name)).toEqual([
        'the name of a passkey cannot contain invisible characters',
      ]);
  });
});

describe('isCounterPlausible', () => {
  it('accepts a counter that rises, and one that is always 0', () => {
    expect(isCounterPlausible(0, 0)).toBe(true);
    expect(isCounterPlausible(0, 1)).toBe(true);
    expect(isCounterPlausible(4, 9)).toBe(true);
  });

  it('notices a counter that stays or falls', () => {
    expect(isCounterPlausible(4, 4)).toBe(false);
    expect(isCounterPlausible(4, 3)).toBe(false);
    expect(isCounterPlausible(4, 0)).toBe(false);
  });
});
