/**
 * The logic of the editor's suggestions, apart from the page, so tests can run it in
 * Node.js: which entries match what the author types, and what a choice puts in the text.
 */

/** One entry in use, as `/search/entries` sends it (`EntrySuggestion` in core). */
export interface Entry {
  /** What a wiki link names, for example `types/cafe`. */
  path: string;
  name: string;
  plural?: string;
  group?: string;
  terms: string[];
  pages?: number;
}

/** Reads the server's answer. Anything that does not have the expected shape is left out. */
export function parseEntries(body: unknown): Entry[] {
  const entries = (body as { entries?: unknown } | null)?.entries;
  return Array.isArray(entries) ? entries.filter(isEntry) : [];
}

function isEntry(value: unknown): value is Entry {
  const e = value as Partial<Entry> | null;
  return (
    typeof e?.path === 'string' &&
    typeof e.name === 'string' &&
    Array.isArray(e.terms) &&
    e.terms.every((t) => typeof t === 'string')
  );
}

export function slugOf(entry: Entry): string {
  return entry.path.slice(entry.path.indexOf('/') + 1);
}

/** Lower case, with no accents and with spaces for punctuation, so "cafe" finds "Café". */
export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Letters that can be wrong in a query. A short word is too close to many others. */
function allowedMistakes(query: string): number {
  return query.length < 4 ? 0 : query.length < 7 ? 1 : 2;
}

/**
 * The fewest changes of one letter that turn `query` into the start of `text`. The author
 * may still be typing, so the rest of `text` does not count.
 */
export function distanceToStart(query: string, text: string): number {
  let row = Array.from({ length: text.length + 1 }, (_, i) => i);
  for (let q = 1; q <= query.length; q++) {
    const next = [q];
    for (let t = 1; t <= text.length; t++)
      next[t] = Math.min(
        (row[t] ?? 0) + 1,
        (next[t - 1] ?? 0) + 1,
        (row[t - 1] ?? 0) + (query[q - 1] === text[t - 1] ? 0 : 1),
      );
    row = next;
  }
  return Math.min(...row);
}

const wordStart = (query: string) => (text: string) => ` ${text}`.includes(` ${query}`);

/** How well an entry matches: a lower number is better, and null is no match. */
function rank(entry: Entry, query: string): number | null {
  const names = [entry.name, entry.plural ?? '', slugOf(entry)].map(fold);
  const terms = entry.terms.map(fold);
  if (names.includes(query)) return 0;
  if (names.some(wordStart(query))) return 1;
  if (terms.includes(query)) return 2;
  if (terms.some(wordStart(query))) return 3;
  const mistakes = allowedMistakes(query);
  if (mistakes === 0) return null;
  // Each extra letter in the query is a change too, so a much longer query cannot match.
  const near = [...names, ...terms].filter((text) => query.length - text.length <= mistakes);
  const distance = Math.min(...near.map((text) => distanceToStart(query, text)));
  return distance <= mistakes ? 3 + distance : null;
}

/**
 * The entries that match, best first (decision 0010): a name or a word in it, then a search
 * word, then either one with a letter or two wrong. An exact match comes first. After that
 * the tag on more pages wins, and then the shorter name.
 */
export function findEntries(entries: readonly Entry[], text: string, limit: number): Entry[] {
  const query = fold(text);
  if (!query) return [];
  return entries
    .flatMap((entry) => {
      const score = rank(entry, query);
      return score === null ? [] : [{ entry, score }];
    })
    .sort(
      (a, b) =>
        a.score - b.score ||
        (b.entry.pages ?? 0) - (a.entry.pages ?? 0) ||
        a.entry.name.length - b.entry.name.length ||
        a.entry.name.localeCompare(b.entry.name, 'en'),
    )
    .slice(0, limit)
    .map(({ entry }) => entry);
}

/** A part of a text field that a choice replaces, and what the author typed there. */
export interface Part {
  start: number;
  end: number;
  query: string;
}

/** The tag that the author is typing, or null between tags. Spaces and commas split tags. */
export function tagAt(value: string, caret: number): Part | null {
  // A loop, because the pattern `/[^\s,]*$/` is slow on a long word with a space after it.
  let start = caret;
  while (start > 0 && !/[\s,]/.test(value.charAt(start - 1))) start--;
  const query = value.slice(start, caret);
  const rest = /^[^\s,]*/.exec(value.slice(caret))?.[0] ?? '';
  return query ? { start, end: caret + rest.length, query } : null;
}

/** The tags of the field, except the one that the author is typing. */
export function otherTags(value: string, part: Part): string[] {
  return `${value.slice(0, part.start)} ${value.slice(part.end)}`
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);
}

/** What a chosen tag puts in the field. After the last tag comes a comma for the next one. */
export function tagText(value: string, part: Part, slug: string): string {
  return /^[\s,]*$/.test(value.slice(part.end)) ? `${slug}, ` : slug;
}

/** The end of the replaced part of a chosen tag, with any separators after the last tag. */
export function tagEnd(value: string, part: Part): number {
  return /^[\s,]*$/.test(value.slice(part.end)) ? value.length : part.end;
}

/** The rest of a link that has its end already: its other words, if any, and the brackets. */
const LINK_END = String.raw`(?:\|[^[\]\n]*)?\]\]`;
const REST_OF_TARGET = new RegExp(String.raw`^[^[\]|\n]*(?=${LINK_END})`);
const AT_LINK_END = new RegExp(`^${LINK_END}`);

/** The target of the wiki link that the author is typing, or null outside of one. */
export function linkAt(value: string, caret: number): Part | null {
  // Only the current line can hold the start, so a long text costs nothing.
  const line = value.slice(value.lastIndexOf('\n', caret - 1) + 1, caret);
  const query = /\[\[([^[\]|]*)$/.exec(line)?.[1];
  if (query === undefined) return null;
  const rest = REST_OF_TARGET.exec(value.slice(caret))?.[0] ?? '';
  return { start: caret - query.length, end: caret + rest.length, query };
}

/** What a chosen entry puts in a wiki link: its path, and the end of the link if it has none. */
export function linkText(value: string, part: Part, entry: Entry): string {
  return AT_LINK_END.test(value.slice(part.end)) ? entry.path : `${entry.path}]]`;
}

/** The entries for a wiki link. After a prefix such as `areas/`, only entries under it. */
export function findLinks(entries: readonly Entry[], query: string, limit: number): Entry[] {
  const [, prefix, rest = ''] = /^\s*([a-z]+\/)(.*)$/.exec(query.toLowerCase()) ?? [];
  if (!prefix) return findEntries(entries, query, limit);
  const under = entries.filter((e) => e.path.startsWith(prefix));
  return rest.trim() ? findEntries(under, rest, limit) : under.slice(0, limit);
}
