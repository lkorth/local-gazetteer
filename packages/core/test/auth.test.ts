import { describe, expect, it } from 'vitest';
import {
  checkDisplayName,
  expiresAt,
  normalizeEmail,
  safeNextPath,
  tokenState,
} from '../src/index.js';

describe('normalizeEmail', () => {
  it('trims and lowercases a plausible address', () => {
    expect(normalizeEmail('  Dot@Anytown.Example ')).toBe('dot@anytown.example');
    expect(normalizeEmail('first.last+tag@mail.anytown.example')).toBe(
      'first.last+tag@mail.anytown.example',
    );
  });

  it('refuses addresses that cannot receive mail', () => {
    for (const bad of [
      '',
      'dot',
      'dot@',
      '@anytown.example',
      'dot@anytown',
      'a b@x.example',
      'a@b@c.example',
      'dot@anytown.',
      '<a>@x.example',
    ]) {
      expect(normalizeEmail(bad), bad).toBeNull();
    }
    expect(normalizeEmail(`${'a'.repeat(250)}@x.example`)).toBeNull();
  });
});

describe('checkDisplayName', () => {
  it('accepts an ordinary name', () => {
    expect(checkDisplayName('Dot at the Library')).toEqual([]);
    expect(checkDisplayName('  mill_rat  ')).toEqual([]);
  });

  it('refuses names that are too short or too long', () => {
    expect(checkDisplayName(' a ')).toEqual(['a display name has 2 to 40 characters']);
    expect(checkDisplayName('x'.repeat(41))).toEqual(['a display name has 2 to 40 characters']);
  });

  it('refuses invisible characters', () => {
    for (const name of ['Dot\u200b', 'Dot\u0007x', 'A\u202eB'])
      expect(checkDisplayName(name)).toEqual([
        'a display name cannot contain invisible characters',
      ]);
  });
});

describe('tokenState', () => {
  const now = new Date('2026-06-01T12:00:00.000Z');
  it('knows valid, expired and used tokens', () => {
    expect(tokenState({ expiresAt: '2026-06-01T12:05:00.000Z', usedAt: null }, now)).toBe('valid');
    expect(tokenState({ expiresAt: '2026-06-01T12:00:00.000Z', usedAt: null }, now)).toBe(
      'expired',
    );
    expect(
      tokenState(
        { expiresAt: '2026-06-01T12:05:00.000Z', usedAt: '2026-06-01T11:59:00.000Z' },
        now,
      ),
    ).toBe('used');
  });

  it('computes expiry times', () => {
    expect(expiresAt(now, 60_000)).toBe('2026-06-01T12:01:00.000Z');
  });
});

describe('safeNextPath', () => {
  it('keeps a path on this site', () => {
    expect(safeNextPath('/edit/elm-park')).toBe('/edit/elm-park');
    expect(safeNextPath('/edit/elm-park?x=1')).toBe('/edit/elm-park?x=1');
  });

  it('refuses anything that could leave the site', () => {
    for (const bad of [
      null,
      undefined,
      '',
      'edit',
      '//evil.example',
      '/\\evil.example',
      'https://evil.example',
      '/a\nb',
      'javascript:alert(1)',
    ])
      expect(safeNextPath(bad)).toBe('/');
  });

  it('never leads back into the sign-in', () => {
    for (const page of [
      '/login',
      '/login/',
      '/login?next=/edit/elm-park',
      '/login#top',
      '/login/verify?token=t',
      '/login/passkey',
      '/logout',
      '/logout/',
      '/account/passkey-offer',
      '/account/passkey-offer/',
      '/account/passkey-offer?next=%2Fedit%2Felm-park',
      '/edit/../login',
    ])
      expect(safeNextPath(page), page).toBe('/');
  });

  it('keeps pages whose address only looks like the sign-in', () => {
    for (const page of [
      '/login-history',
      '/logout-point',
      '/account',
      '/account/passkeys/p1',
      '/search?q=/login',
      '/edit?title=%2Flogin%2F',
      '/elm-park#/login',
    ])
      expect(safeNextPath(page), page).toBe(page);
  });
});
