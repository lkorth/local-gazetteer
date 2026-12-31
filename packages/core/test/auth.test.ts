import { describe, expect, it } from 'vitest';
import {
  SESSION_IDLE_MS,
  SESSION_MAX_MS,
  SESSION_RENEWAL_MS,
  checkDisplayName,
  expiresAt,
  normalizeEmail,
  renewedSessionEnd,
  safeNextPath,
  sessionEnd,
  tokenState,
} from '../src/index.js';

describe('normalizeEmail', () => {
  it('refuses characters that nobody can see', () => {
    for (const hidden of ['\u200b', '\u202e', '\u00ad', '\0', '\x7f'])
      expect(normalizeEmail(`dot${hidden}@anytown.example`)).toBeNull();
  });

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
    expect(checkDisplayName(' a ')).toEqual(['A display name must be 2 to 40 characters.']);
    expect(checkDisplayName('x'.repeat(41))).toEqual([
      'A display name must be 2 to 40 characters.',
    ]);
  });

  it('refuses invisible characters', () => {
    for (const name of ['Dot\u200b', 'Dot\u0007x', 'A\u202eB'])
      expect(checkDisplayName(name)).toEqual([
        'A display name can’t contain invisible characters.',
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

describe('the end of a session', () => {
  const signIn = new Date('2026-06-01T12:00:00.000Z');
  const after = (ms: number) => new Date(signIn.getTime() + ms);
  const limit = after(SESSION_MAX_MS).toISOString();
  const session = (expiresAt: string) => ({ createdAt: signIn.toISOString(), expiresAt });

  it('is 30 days after the last use, and one year after the sign-in at the latest', () => {
    expect(sessionEnd(signIn, signIn)).toBe('2026-07-01T12:00:00.000Z');
    const lastFull = SESSION_MAX_MS - SESSION_IDLE_MS;
    expect(sessionEnd(signIn, after(lastFull))).toBe(limit);
    expect(sessionEnd(signIn, after(lastFull - 1))).toBe(after(SESSION_MAX_MS - 1).toISOString());
    expect(sessionEnd(signIn, after(lastFull + 1))).toBe(limit);
    expect(limit).toBe('2027-06-01T12:00:00.000Z');
  });

  it('moves once a day at most', () => {
    const fresh = session(sessionEnd(signIn, signIn));
    expect(renewedSessionEnd(fresh, signIn)).toBeNull();
    expect(renewedSessionEnd(fresh, after(SESSION_RENEWAL_MS - 1))).toBeNull();
    expect(renewedSessionEnd(fresh, after(SESSION_RENEWAL_MS))).toBe('2026-07-02T12:00:00.000Z');
  });

  it('moves until the last moment, and never after it', () => {
    const fresh = session(sessionEnd(signIn, signIn));
    const last = after(SESSION_IDLE_MS - 1);
    expect(renewedSessionEnd(fresh, last)).toBe(sessionEnd(signIn, last));
    expect(renewedSessionEnd(fresh, after(SESSION_IDLE_MS))).toBeNull();
    expect(renewedSessionEnd(fresh, after(SESSION_MAX_MS * 2))).toBeNull();
  });

  it('moves to the limit once, also by less than a day, and then stays', () => {
    const hour = 60 * 60 * 1000;
    const renewed = after(SESSION_MAX_MS - SESSION_IDLE_MS - hour);
    const nearLimit = session(sessionEnd(signIn, renewed));
    const next = new Date(renewed.getTime() + SESSION_RENEWAL_MS);
    expect(renewedSessionEnd(nearLimit, next)).toBe(limit);
    for (const days of [2, 10, 29])
      expect(
        renewedSessionEnd(session(limit), new Date(renewed.getTime() + days * SESSION_RENEWAL_MS)),
      ).toBeNull();
  });

  it('reaches the limit with a use each day', () => {
    let current = session(sessionEnd(signIn, signIn));
    let renewals = 0;
    for (let now = signIn; Date.parse(current.expiresAt) > now.getTime();) {
      now = new Date(now.getTime() + SESSION_RENEWAL_MS / 4);
      const end = renewedSessionEnd(current, now);
      if (end) renewals += 1;
      current = session(end ?? current.expiresAt);
    }
    expect(current.expiresAt).toBe(limit);
    expect(renewals).toBe((SESSION_MAX_MS - SESSION_IDLE_MS) / SESSION_RENEWAL_MS);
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
