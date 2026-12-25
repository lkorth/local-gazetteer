import { relativeWords } from './relative.js';

const MINUTE = 60_000;
/** Words are for less than seven calendar days, and a day can have 25 hours. */
const EIGHT_DAYS = 8 * 24 * 60 * MINUTE;

/**
 * Puts words such as "yesterday" in front of each recent date with `data-relative`, and keeps
 * them right while the page is open. The exact date stays next to them in smaller text.
 */
export function showRelativeTimes(): void {
  const times = [...document.querySelectorAll<HTMLTimeElement>('time[data-relative]')].map(
    (time) => ({ time, exact: time.textContent, words: null as Text | null }),
  );
  if (!times.length) return;
  const { lang, dataset } = document.documentElement;
  let wordsFor: ReturnType<typeof relativeWords>;
  try {
    wordsFor = relativeWords(lang, dataset.timeZone ?? '');
  } catch {
    // An old browser can miss the time zone, the language or all of it. The exact dates stay.
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;

  function refresh(isTick: boolean): void {
    clearTimeout(timer);
    // Nobody sees a page in the background, so it has no timer.
    if (document.hidden) return;
    const now = Date.now();
    for (const entry of times) {
      const { time, exact, words } = entry;
      // A screen reader can read out a link again when its text changes under the focus.
      if (isTick && time.closest('a:focus')) continue;
      const text = wordsFor(time.dateTime, now);
      if (text === null) {
        if (words) time.textContent = exact;
        entry.words = null;
      } else if (words) {
        // Only this text changes, so a selection of the exact date stays.
        if (words.data !== text) words.data = text;
      } else {
        const small = document.createElement('span');
        small.className = 'time-exact';
        small.textContent = `(${exact})`;
        entry.words = document.createTextNode(text);
        time.replaceChildren(entry.words, ' ', small);
      }
    }
    // Also for a time in the future, which gets words when a slow clock has reached it.
    if (times.some(({ time }) => Date.parse(time.dateTime) > now - EIGHT_DAYS))
      timer = setTimeout(refresh, MINUTE, true);
  }

  refresh(false);
  document.addEventListener('visibilitychange', () => refresh(false));
  // A computer that was asleep does not always tell the page, but the reader comes back to it.
  window.addEventListener('focus', () => refresh(false));
  // The browser can bring back a page that it kept in memory, with the words from before.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) refresh(false);
  });
}
