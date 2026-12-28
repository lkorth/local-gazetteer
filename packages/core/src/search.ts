import type { Root as MdastRoot, RootContent } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { LinkedEntry } from './markdown.js';
import { transformWikiLinks } from './markdown.js';
import type { PageSummary, PageType } from './page.js';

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
  const parts: string[] = [];
  const walk = (node: MdastRoot | RootContent): void => {
    if (node.type === 'html') return;
    if (node.type === 'image' || node.type === 'imageReference') parts.push(node.alt ?? '');
    else if ('value' in node && typeof node.value === 'string') parts.push(node.value);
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
 * A word starts with a letter or a digit and keeps the combining marks that follow, such
 * as the separate accents of "résumé" from some keyboards. The tokenizer removes them.
 */
export function searchMatchExpression(query: string): string | null {
  const terms = searchTerms(query).slice(0, MAX_SEARCH_TERMS);
  if (!terms.length) return null;
  return terms.map((term) => ([...term].length === 1 ? `"${term}"` : `"${term}"*`)).join(' ');
}

function searchTerms(query: string): string[] {
  const words = normalizeSearchQuery(query).match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];
  return [...new Set(words.map((w) => w.toLowerCase()))];
}

/** Shorter words have to be equal: "car" is no form of "carpenter". */
const MIN_STEM_LENGTH = 4;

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
  const [shorter = [], longer = []] = [titleWords(a), titleWords(b)].sort(
    (x, y) => x.length - y.length,
  );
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
  /** Without its place types and tags, which no result shows: they cost a query per match. */
  page: Omit<PageSummary, 'placeType' | 'otherPlaceTypes' | 'eventCategories' | 'tags'>;
  /** Words from the page body around the matches, with marks around the matched words. */
  snippet: string;
  /** The address of a place with the same marks, only if it has a matched word. */
  address?: string;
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
