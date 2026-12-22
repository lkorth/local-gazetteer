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
  const words = normalizeSearchQuery(query).match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu);
  if (!words) return null;
  const terms = [...new Set(words.map((w) => w.toLowerCase()))].slice(0, MAX_SEARCH_TERMS);
  return terms.map((term) => ([...term].length === 1 ? `"${term}"` : `"${term}"*`)).join(' ');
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
