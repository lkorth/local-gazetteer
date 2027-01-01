import { describe, expect, it } from 'vitest';
import {
  RATE_LIMITS,
  answerLimit,
  clientNetwork,
  editLimit,
  periodEnd,
  photoLimit,
  questionLimit,
  reportLimit,
  secondsUntil,
  waitInWords,
} from '../src/index.js';

describe('editLimit', () => {
  it('is stricter for a new account than for any other', () => {
    expect(editLimit('new')).toBe(RATE_LIMITS.editNew);
    for (const level of ['trusted', 'moderator', 'admin'] as const)
      expect(editLimit(level)).toBe(RATE_LIMITS.editTrusted);
    expect(RATE_LIMITS.editNew.requests).toBeLessThan(RATE_LIMITS.editTrusted.requests);
  });
});

describe('photoLimit', () => {
  it('is stricter for a new account than for any other', () => {
    expect(photoLimit('new')).toBe(RATE_LIMITS.photoNew);
    for (const level of ['trusted', 'moderator', 'admin'] as const)
      expect(photoLimit(level)).toBe(RATE_LIMITS.photoTrusted);
    expect(RATE_LIMITS.photoNew.requests).toBeLessThan(RATE_LIMITS.photoTrusted.requests);
  });
});

describe('questionLimit', () => {
  it('is stricter for a new account than for any other', () => {
    expect(questionLimit('new')).toBe(RATE_LIMITS.questionNew);
    for (const level of ['trusted', 'moderator', 'admin'] as const)
      expect(questionLimit(level)).toBe(RATE_LIMITS.questionTrusted);
    expect(RATE_LIMITS.questionNew.requests).toBeLessThan(RATE_LIMITS.questionTrusted.requests);
  });
});

describe('answerLimit', () => {
  it('is stricter for a new account than for any other', () => {
    expect(answerLimit('new')).toBe(RATE_LIMITS.answerNew);
    for (const level of ['trusted', 'moderator', 'admin'] as const)
      expect(answerLimit(level)).toBe(RATE_LIMITS.answerTrusted);
    expect(RATE_LIMITS.answerNew.requests).toBeLessThan(RATE_LIMITS.answerTrusted.requests);
  });
});

describe('reportLimit', () => {
  it('is stricter for a new account than for any other', () => {
    expect(reportLimit('new')).toBe(RATE_LIMITS.reportNew);
    for (const level of ['trusted', 'moderator', 'admin'] as const)
      expect(reportLimit(level)).toBe(RATE_LIMITS.reportTrusted);
    expect(RATE_LIMITS.reportNew.requests).toBeLessThan(RATE_LIMITS.reportTrusted.requests);
  });
});

describe('periodEnd', () => {
  const hour = { requests: 1, periodSeconds: 3600 };

  it('is the next full period of the clock', () => {
    expect(periodEnd(hour, new Date('2026-06-01T12:20:30.000Z')).toISOString()).toBe(
      '2026-06-01T13:00:00.000Z',
    );
  });

  it('starts a new period exactly at the end of the last one', () => {
    expect(periodEnd(hour, new Date('2026-06-01T23:59:59.999Z')).toISOString()).toBe(
      '2026-06-02T00:00:00.000Z',
    );
    expect(periodEnd(hour, new Date('2026-06-02T00:00:00.000Z')).toISOString()).toBe(
      '2026-06-02T01:00:00.000Z',
    );
  });
});

describe('the wait', () => {
  const now = new Date('2026-06-01T12:00:00.000Z');

  it('is rounded up to whole seconds, and is never zero', () => {
    expect(secondsUntil(new Date('2026-06-01T12:00:10.001Z'), now)).toBe(11);
    expect(secondsUntil(now, now)).toBe(1);
    expect(secondsUntil(new Date('2026-06-01T11:00:00.000Z'), now)).toBe(1);
  });

  it('reads as minutes, and as hours if it is longer than one', () => {
    expect(waitInWords(1)).toBe('1 minute');
    expect(waitInWords(60)).toBe('1 minute');
    expect(waitInWords(61)).toBe('2 minutes');
    expect(waitInWords(3600)).toBe('60 minutes');
    expect(waitInWords(3601)).toBe('2 hours');
    expect(waitInWords(24 * 3600)).toBe('24 hours');
  });
});

describe('clientNetwork', () => {
  it('keeps an IPv4 address whole', () => {
    expect(clientNetwork('203.0.113.7')).toBe('203.0.113.7');
    expect(clientNetwork(' 203.0.113.7 ')).toBe('203.0.113.7');
  });

  it.each([
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:0DB8:0001:0002::1', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['2001:db8:1:2:3:4:192.0.2.1', '2001:db8:1:2::/64'],
    ['2001:db8:1:2:3:4:5::', '2001:db8:1:2::/64'],
    ['::1', '0:0:0:0::/64'],
    ['::', '0:0:0:0::/64'],
  ])('keeps the first 64 bits of the IPv6 address %s', (address, network) =>
    expect(clientNetwork(address)).toBe(network),
  );

  it('treats an IPv4 address in IPv6 form as IPv4', () => {
    expect(clientNetwork('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(clientNetwork('::ffff:cb00:7107')).toBe('203.0.113.7');
  });

  it.each([
    '',
    'unknown',
    '203.0.113',
    '203.0.113.256',
    '203.0.113.7, 198.51.100.1',
    '2001:db8',
    '2001:db8::1::2',
    '1:2:3:4:5:6:7:8:9',
    '1:2:3:4::5:6:7:8',
    '2001:db8::xyz',
    '203.0.113.7::1',
    'zz::1',
    '::zz',
  ])('refuses "%s"', (text) => expect(clientNetwork(text)).toBeNull());
});
