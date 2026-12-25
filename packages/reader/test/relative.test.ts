import { describe, expect, it } from 'vitest';
import { relativeWords } from '../src/index.js';

const CHICAGO = 'America/Chicago';

/** The words at the time `now` for something that happened at `then`. */
const words = (then: string, now: string, timeZone = CHICAGO, locale = 'en-US') =>
  relativeWords(locale, timeZone)(then, Date.parse(now));

describe('relativeWords', () => {
  it.each([
    ['2026-06-10T17:00:00Z', 'this minute'],
    ['2026-06-10T16:59:01Z', 'this minute'],
    ['2026-06-10T16:59:00Z', '1 minute ago'],
    ['2026-06-10T16:55:00Z', '5 minutes ago'],
    ['2026-06-10T16:00:01Z', '59 minutes ago'],
    ['2026-06-10T16:00:00Z', '1 hour ago'],
    ['2026-06-10T05:00:00Z', '12 hours ago'],
    ['2026-06-10T04:59:59Z', 'yesterday'],
    ['2026-06-09T05:00:00Z', 'yesterday'],
    ['2026-06-09T04:59:59Z', '2 days ago'],
    ['2026-06-04T05:00:00Z', '6 days ago'],
    ['2026-06-04T04:59:59Z', null],
    ['2025-06-10T17:00:00Z', null],
  ])('at noon in the locality, %s is %s', (then, expected) => {
    expect(words(then, '2026-06-10T17:00:00Z')).toBe(expected);
  });

  it('counts minutes across midnight, and days from one hour on', () => {
    // 11:50 PM in the locality, seen at 12:49 AM and at 12:50 AM.
    expect(words('2026-06-10T04:50:00Z', '2026-06-10T05:49:00Z')).toBe('59 minutes ago');
    expect(words('2026-06-10T04:50:00Z', '2026-06-10T05:50:00Z')).toBe('yesterday');
  });

  it('counts the days of the time zone that it gets', () => {
    const [then, now] = ['2026-06-10T04:30:00Z', '2026-06-10T07:30:00Z'];
    expect(words(then, now, CHICAGO)).toBe('yesterday');
    expect(words(then, now, 'UTC')).toBe('3 hours ago');
    expect(words(then, now, 'Asia/Kolkata')).toBe('3 hours ago');
  });

  it('counts across the end of a year', () => {
    expect(words('2026-12-31T18:00:00Z', '2027-01-01T18:00:00Z')).toBe('yesterday');
    expect(words('2026-12-28T18:00:00Z', '2027-01-03T18:00:00Z')).toBe('6 days ago');
    expect(words('2026-12-27T18:00:00Z', '2027-01-03T18:00:00Z')).toBeNull();
  });

  it('counts a day of 23 hours as one day', () => {
    // On March 8, 2026 the clocks in Chicago go from 2 AM to 3 AM.
    expect(words('2026-03-08T07:30:00Z', '2026-03-08T08:30:00Z')).toBe('1 hour ago');
    expect(words('2026-03-08T06:00:00Z', '2026-03-09T04:59:00Z')).toBe('22 hours ago');
    expect(words('2026-03-08T06:00:00Z', '2026-03-09T05:00:00Z')).toBe('yesterday');
    expect(words('2026-03-08T05:59:00Z', '2026-03-09T05:00:00Z')).toBe('2 days ago');
    expect(words('2026-03-03T06:00:00Z', '2026-03-09T05:00:00Z')).toBe('6 days ago');
    expect(words('2026-03-03T05:59:00Z', '2026-03-09T05:00:00Z')).toBeNull();
  });

  it('counts a day of 25 hours as one day', () => {
    // On November 1, 2026 they go from 2 AM back to 1 AM, so 1:30 AM comes twice.
    expect(words('2026-11-01T06:30:00Z', '2026-11-01T07:30:00Z')).toBe('1 hour ago');
    expect(words('2026-11-01T05:00:00Z', '2026-11-02T05:30:00Z')).toBe('24 hours ago');
    expect(words('2026-11-01T05:00:00Z', '2026-11-02T06:00:00Z')).toBe('yesterday');
    expect(words('2026-11-01T04:59:00Z', '2026-11-02T06:00:00Z')).toBe('2 days ago');
  });

  it('counts across the end of a year where the day starts first', () => {
    // 11:30 PM on December 31, seen one hour later. In UTC it is still the morning before.
    for (const [zone, then, now] of [
      ['Pacific/Kiritimati', '2026-12-31T09:30:00Z', '2026-12-31T10:30:00Z'],
      ['Pacific/Apia', '2026-12-31T10:30:00Z', '2026-12-31T11:30:00Z'],
    ] as const) {
      expect(words(then, now, zone)).toBe('yesterday');
      expect(words(then, now, 'UTC')).toBe('1 hour ago');
    }
  });

  it('counts the days where the clocks change at midnight', () => {
    const havana = (then: string, now: string) => words(then, now, 'America/Havana');
    // On March 8, 2026 there is no hour after midnight: 11:59 PM is followed by 1 AM.
    expect(havana('2026-03-08T04:30:00Z', '2026-03-08T05:30:00Z')).toBe('yesterday');
    expect(havana('2026-03-08T05:00:00Z', '2026-03-09T03:59:00Z')).toBe('22 hours ago');
    expect(havana('2026-03-08T05:00:00Z', '2026-03-09T04:00:00Z')).toBe('yesterday');
    // On November 1, the hour after midnight comes twice.
    expect(havana('2026-11-01T03:59:00Z', '2026-11-01T05:30:00Z')).toBe('yesterday');
    expect(havana('2026-11-01T04:00:00Z', '2026-11-02T04:59:00Z')).toBe('24 hours ago');
    expect(havana('2026-11-01T04:00:00Z', '2026-11-02T05:00:00Z')).toBe('yesterday');
  });

  it('never speaks of the future', () => {
    expect(words('2026-06-10T17:00:59Z', '2026-06-10T17:00:00Z')).toBe('this minute');
    expect(words('2026-06-10T17:01:00Z', '2026-06-10T17:00:00Z')).toBeNull();
    expect(words('2026-06-10T17:03:00Z', '2026-06-10T17:00:00Z')).toBeNull();
    expect(words('2027-06-10T17:00:00Z', '2026-06-10T17:00:00Z')).toBeNull();
  });

  it.each(['', 'yesterday', '2026-13-45T00:00:00Z'])('has no words for “%s”', (then) => {
    expect(words(then, '2026-06-10T17:00:00Z')).toBeNull();
  });

  it('speaks the language of the site', () => {
    const now = '2026-06-10T17:00:00Z';
    expect(words('2026-06-10T16:55:00Z', now, 'Europe/Berlin', 'de')).toBe('vor 5 Minuten');
    expect(words('2026-06-09T17:00:00Z', now, 'Europe/Berlin', 'de')).toBe('gestern');
    expect(words('2026-06-09T17:00:00Z', now, 'Europe/Paris', 'fr')).toBe('hier');
  });

  it('refuses a time zone or a locale that the browser does not know', () => {
    expect(() => relativeWords('en-US', 'Nowhere/Special')).toThrow(RangeError);
    expect(() => relativeWords('en-US', '')).toThrow(RangeError);
    expect(() => relativeWords('not_a_locale', CHICAGO)).toThrow(RangeError);
    // A valid tag, for which Intl would silently take the language of the device.
    expect(() => relativeWords('xx', CHICAGO)).toThrow(RangeError);
  });
});
