const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Makes the function that turns an ISO timestamp into words such as "5 minutes ago" or
 * "yesterday". It returns null where the exact date has to stand alone: for a time seven days
 * ago or more, in the future, or not valid.
 *
 * Days are calendar days in `timeZone`, the zone of the exact dates on the page. So a time late
 * last evening is "yesterday" as soon as it is an hour old, also for a reader far away.
 *
 * Throws if the browser does not know the locale or the time zone, or has no words at all.
 */
export function relativeWords(
  locale: string,
  timeZone: string,
): (iso: string, now: number) => string | null {
  // Intl takes the language of the device in place of a valid tag that it does not know.
  if (!Intl.RelativeTimeFormat.supportedLocalesOf(locale).length) throw new RangeError(locale);
  const words = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  // Read by the code below, so its locale is fixed: month/day/year.
  const date = new Intl.DateTimeFormat('en-US', { timeZone });
  /** Counts calendar days. A day with a clock change has 23 or 25 hours, so hours cannot. */
  const dayNumber = (time: number) => {
    const [month = 0, day, year = 0] = date.format(time).split('/').map(Number);
    return Date.UTC(year, month - 1, day) / DAY;
  };

  return (iso, now) => {
    const then = Date.parse(iso);
    const age = now - then;
    // The clock of a device can be a little slow. The comparison is also false for NaN.
    if (!(age > -MINUTE)) return null;
    if (age < HOUR) return words.format(-Math.floor(Math.max(age, 0) / MINUTE), 'minute');
    const days = dayNumber(now) - dayNumber(then);
    if (days >= 7) return null;
    return days ? words.format(-days, 'day') : words.format(-Math.floor(age / HOUR), 'hour');
  };
}
