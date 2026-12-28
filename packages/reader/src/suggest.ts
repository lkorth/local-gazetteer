/**
 * The logic of search suggestions, apart from the page, so tests can run it in Node.js.
 * `main.ts` connects it to the search boxes.
 */

/** One suggestion, as `/search/suggest` sends it. */
export interface Suggestion {
  title: string;
  /** A path on this site. Choosing the suggestion opens it. */
  path: string;
  /** The kind of page, and its area if it has one. */
  kind: string;
  /** Words around the match, or the address if it matches. Each part is text, with true for a matched word. */
  excerpt: [string, boolean][];
}

/**
 * Fewest letters and digits in a query before the script asks for suggestions. The server
 * answers shorter queries with no suggestions (`MIN_SUGGEST_CHARACTERS` in search-routes.ts).
 */
export const MIN_SUGGEST_CHARACTERS = 2;

/**
 * The address that answers a query, or null if the query is too short. The query is
 * trimmed and lower case, like the server's cache key, so the browser cache shares entries
 * with the edge.
 */
export function suggestUrl(value: string): string | null {
  const query = value.replace(/\s+/g, ' ').trim().toLowerCase();
  const characters = query.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  if (characters < MIN_SUGGEST_CHARACTERS) return null;
  return `/search/suggest?q=${encodeURIComponent(query)}`;
}

/**
 * Reads the server's answer. Anything that does not have the expected shape is left out,
 * and so is a path that leads off this site: the script only ever navigates within it.
 */
export function parseSuggestions(body: unknown): Suggestion[] {
  const results = (body as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return [];
  return results.filter(isSuggestion);
}

function isSuggestion(value: unknown): value is Suggestion {
  const s = value as Partial<Suggestion> | null;
  return (
    typeof s?.title === 'string' &&
    typeof s.kind === 'string' &&
    typeof s.path === 'string' &&
    isPathOnThisSite(s.path) &&
    Array.isArray(s.excerpt) &&
    s.excerpt.every(
      (part) => Array.isArray(part) && typeof part[0] === 'string' && typeof part[1] === 'boolean',
    )
  );
}

/**
 * True if the browser reads `path` as a path on the current site. The URL parser decides,
 * as the browser does: it treats a backslash as a slash and drops tabs and line breaks.
 */
function isPathOnThisSite(path: string): boolean {
  const base = 'https://this-site.invalid';
  return path.startsWith('/') && new URL(path, base).origin === base;
}

/**
 * The option that an arrow key makes active. -1 means none: focus stays in the text box.
 * Down from the last option, or up from the first, goes back to the text box.
 */
export function moveActive(current: number, step: 1 | -1, count: number): number {
  if (count === 0) return -1;
  if (current === -1) return step === 1 ? 0 : count - 1;
  const next = current + step;
  return next < 0 || next >= count ? -1 : next;
}
