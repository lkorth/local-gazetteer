import type { Root as MdastRoot, RootContent } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';
import type { LinkedEntry } from './markdown.js';
import { photoIdOfImage } from './photo-text.js';
import { transformWikiLinks } from './markdown.js';
import type { PageSummary, PageType } from './page.js';
import type { PhotoPicture } from './photos.js';

/** Longest search query the server reads. The rest is ignored. */
export const MAX_SEARCH_QUERY_LENGTH = 200;

/** Most words of a query that take part in a search. */
export const MAX_SEARCH_TERMS = 8;

/**
 * Marks around the matched words in a search snippet. They are private-use characters, so
 * no page text contains them: `plainText` removes them. The renderer escapes the snippet,
 * then turns the marks into `<mark>` elements.
 */
export const SNIPPET_MARK_START = '\uE000';
export const SNIPPET_MARK_END = '\uE001';

/** Gives a whole address to a path, to take it apart. */
const ANY_SITE = 'https://site.invalid';

const MARKS = /[\uE000\uE001]/g;

const BLOCK_TYPES = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'list',
  'listItem',
  'code',
  'table',
  'tableRow',
  'tableCell',
  'footnoteDefinition',
  'thematicBreak',
  // A line break inside a paragraph, which is not a block but also separates words.
  'break',
]);

/**
 * The words of a page body as readers see them, for the search index. Markdown syntax goes,
 * link labels and image descriptions stay, wiki links become their labels, and link
 * addresses and raw HTML are left out. The index has no vocabulary, so a link to an entry
 * with no label gets the words of its slug: `[[areas/old-town]]` becomes "old town".
 *
 * The descriptions of photos stay out. The index changes only when the page does, so it would keep
 * the words about a photo that was removed, or show those about one that still waits.
 */
export function plainText(markdown: string): string {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(
      () => (tree: MdastRoot) =>
        transformWikiLinks(tree, { pageExists: () => true, entry: slugWords }),
    );
  const tree = processor.runSync(processor.parse(markdown)) as MdastRoot;
  const addresses = new Map<string, string>();
  visit(tree, 'definition', ({ identifier, url }) => {
    if (!addresses.has(identifier)) addresses.set(identifier, url);
  });
  const isPhoto = (address = '') => {
    if (!URL.canParse(address, ANY_SITE)) return false;
    const { origin, pathname } = new URL(address, ANY_SITE);
    const id = photoIdOfImage(pathname);
    // The full address of a photo can be one of this site, whose name is not known here.
    return origin === ANY_SITE ? id !== undefined : typeof id === 'string';
  };
  const parts: string[] = [];
  const walk = (node: MdastRoot | RootContent): void => {
    if (node.type === 'html') return;
    if (node.type === 'image' || node.type === 'imageReference') {
      const url = node.type === 'image' ? node.url : addresses.get(node.identifier);
      if (!isPhoto(url)) parts.push(node.alt ?? '');
    } else if ('value' in node && typeof node.value === 'string') parts.push(node.value);
    if ('children' in node) for (const child of node.children) walk(child);
    // A space between blocks, so the last word of one paragraph does not join the next.
    if (BLOCK_TYPES.has(node.type)) parts.push(' ');
  };
  walk(tree);
  return parts.join('').replace(MARKS, '').replace(/\s+/g, ' ').trim();
}

/** The query as the search page shows it: one line, trimmed, and not too long. */
export function normalizeSearchQuery(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_SEARCH_QUERY_LENGTH).trim();
}

/**
 * Turns a reader's query into an FTS5 match expression, or null if it has no words.
 *
 * Each word becomes a quoted prefix term, so "panc" finds "pancakes". A word of one character
 * must match whole: as a prefix, it matches a large part of the index, which is slow. A
 * quoted term is plain text to FTS5: a reader cannot write operators such as OR, NEAR or
 * column filters. Every word must match, because FTS5 joins terms with AND.
 *
 * The index leaves out what the addresses of the site share, so a full address such as
 * "112 Hill Street, Anytown" would find nothing. `shared` has these parts, from
 * `sharedAddressParts`. If the query ends with some of them, a page also matches if its address
 * has all the other words (decision 0015). With `typing`, the last word can be unfinished.
 *
 * A word starts with a letter or a digit and keeps the combining marks that follow, such
 * as the separate accents of "résumé" from some keyboards. The tokenizer removes them.
 */
export function searchMatchExpression(
  query: string,
  shared: readonly string[] = [],
  { typing = false }: { typing?: boolean } = {},
): string | null {
  const words = searchWords(query);
  if (!words.length) return null;
  const all = allOf(words);
  const left = wordsBeforeShared(words.map(foldWord), shared.map(foldedWords), typing);
  if (left === 0 || left === words.length) return all;
  return `(${all}) OR (address : (${allOf(words.slice(0, left))}))`;
}

function allOf(words: string[]): string {
  return [...new Set(words)]
    .slice(0, MAX_SEARCH_TERMS)
    .map((word) => ([...word].length === 1 ? `"${word}"` : `"${word}"*`))
    .join(' ');
}

/**
 * How many words are left if the shared parts at the end are taken away, each at most once and in
 * any order. It tries every order, because one part can end with another, as "Old Anytown" with
 * "Anytown". The one that leaves the fewest words counts.
 */
function wordsBeforeShared(words: string[], parts: string[][], typing: boolean): number {
  let left = words.length;
  parts.forEach((part, i) => {
    // While someone types, the query can end inside the part, and inside a word of it.
    for (let count = typing ? 1 : part.length; count > 0 && count <= part.length; count++) {
      const start = words.length - count;
      const matches = part.slice(0, count).every((word, k) => {
        const typed = words[start + k];
        if (typed === undefined) return false;
        return typing && k === count - 1 ? word.startsWith(typed) : word === typed;
      });
      if (!matches) continue;
      const others = parts.filter((_, other) => other !== i);
      left = Math.min(left, wordsBeforeShared(words.slice(0, start), others, false));
    }
  });
  return left;
}

/** The words of a text in lower case, in order, with repeated ones. */
function searchWords(text: string): string[] {
  const words = normalizeSearchQuery(text).match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];
  return words.map((word) => word.toLowerCase());
}

/** A word without its accents, to compare it as the index does. */
function foldWord(word: string): string {
  return word.normalize('NFKD').replace(/\p{M}/gu, '');
}

function foldedWords(text: string): string[] {
  return searchWords(text).map(foldWord);
}

function searchTerms(query: string): string[] {
  return [...new Set(searchWords(query))];
}

/** Shorter words have to be equal: "car" is no form of "carpenter". */
export const MIN_STEM_LENGTH = 4;

/**
 * An FTS5 match expression for the titles that share a word with this one, or null if it has no
 * word to look for. It is for the index that keeps words as written. It finds too much, so
 * `isSimilarTitle` has to choose from the results.
 *
 * It looks for the words that `isSameWord` accepts: the ones that start with a word of this title,
 * and the ones that such a word starts with. So "Luckys" finds "Lucky's Diner".
 */
export function titleMatchExpression(title: string): string | null {
  // As in `titleWords`, a separate accent is no letter. But the index keeps letters such as "й",
  // which NFKD would take apart.
  const words = searchTerms(title.normalize('NFC').replace(/[\u0300-\u036f]/g, ''))
    .map((word) => [...word])
    .filter((letters) => letters.length > 1)
    .slice(0, MAX_SEARCH_TERMS);
  if (!words.length) return null;
  const terms = words.flatMap((letters) => [
    `"${letters.join('')}"*`,
    ...letters
      .slice(MIN_STEM_LENGTH)
      .map((_, i) => `"${letters.slice(0, MIN_STEM_LENGTH + i).join('')}"`),
  ]);
  return `title : (${[...new Set(terms)].join(' OR ')})`;
}

/**
 * True if two titles can name the same thing: two thirds of the words of the shorter one are in
 * the other. So "Elm Street Park" is similar to "Elm Park", and "Oak Street" not to "Elm Street".
 * Case, accents, word order and different ends of a word do not count.
 */
export function isSimilarTitle(a: string, b: string): boolean {
  return shareWords(titleWords(a), titleWords(b));
}

/** The same for titles in words. */
export function shareWords(a: readonly string[], b: readonly string[]): boolean {
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  const shared = shorter.filter((word) => longer.some((other) => isSameWord(word, other)));
  return shared.length > 0 && shared.length * 3 >= shorter.length * 2;
}

/** The words of a title, without single letters such as the end of "Lucky's". */
function titleWords(title: string): string[] {
  return searchTerms(title.normalize('NFKD').replace(/\p{M}/gu, '')).filter(
    (word) => [...word].length > 1,
  );
}

function isSameWord(a: string, b: string): boolean {
  if (a === b) return true;
  return Math.min(a.length, b.length) >= MIN_STEM_LENGTH && (a.startsWith(b) || b.startsWith(a));
}

export interface SearchFilter {
  type?: PageType;
  /** An active area. Pages that name a retired area it replaces match too. */
  area?: string;
}

export interface SearchResult {
  /**
   * Without its place types and tags, which no result shows: they cost a query per match.
   * Without its address too, which is in `address` if it matched.
   */
  page: Omit<PageSummary, 'placeType' | 'otherPlaceTypes' | 'eventCategories' | 'tags' | 'address'>;
  /** Words from the page body around the matches, with marks around the matched words. */
  snippet: string;
  /** The address of a place with the same marks, only if it has a matched word. */
  address?: string;
  /** The main photo of the page, only if everyone may see it and the search asked for it. */
  photo?: PhotoPicture;
}

export interface SnippetPart {
  text: string;
  marked: boolean;
}

/** Splits a snippet from the search index at its marks. */
export function splitSnippet(snippet: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  let marked = false;
  for (const piece of snippet.split(/([\uE000\uE001])/)) {
    if (piece === SNIPPET_MARK_START) marked = true;
    else if (piece === SNIPPET_MARK_END) marked = false;
    else if (piece) parts.push({ text: piece, marked });
  }
  return parts;
}

/** "areas/old-town" → "old town": the words of an entry's slug, for `plainText`. */
function slugWords(storageSlug: string): LinkedEntry {
  return { path: '', name: storageSlug.slice(storageSlug.indexOf('/') + 1).replace(/-/g, ' ') };
}
