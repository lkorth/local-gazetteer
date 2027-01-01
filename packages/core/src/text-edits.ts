/** Changes to the text of a page that the editor makes for its author. */
import { visit } from 'unist-util-visit';
import { parseMarkdown, rangeOf } from './markdown-tree.js';
import { splitSection } from './section-links.js';
import { ENTRY_PREFIXES, isValidPageSlug, parseEntrySlug, slugify } from './slug.js';

/** `text` takes the place of what is between `start` and `end`. */
export interface Edit {
  start: number;
  end: number;
  text: string;
}

/** Applies edits that don't overlap. */
export function applyEdits(text: string, edits: readonly Edit[]): string {
  return [...edits]
    .sort((a, b) => b.start - a.start || b.end - a.end)
    .reduce(
      (all, { start, end, text: words }) => all.slice(0, start) + words + all.slice(end),
      text,
    );
}

/** One edit that does the same as several, so the browser can undo it in one step. */
export function asOneEdit(text: string, edits: readonly Edit[]): Edit {
  const start = Math.min(...edits.map((edit) => edit.start));
  const end = Math.max(...edits.map((edit) => edit.end));
  const moved = edits.map((edit) => ({
    ...edit,
    start: edit.start - start,
    end: edit.end - start,
  }));
  return { start, end, text: applyEdits(text.slice(start, end), moved) };
}

/** True if a list item starts between these places. */
function startsItem(markdown: string, from: number, to: number): boolean {
  let found = false;
  visit(parseMarkdown(markdown), 'listItem', (node) => {
    const [start] = rangeOf(node);
    if (start >= from && start < to) found = true;
  });
  return found;
}

const LIST_ITEM = /^([ \t]*)([-*+]|(\d{1,9})([.)]))([ \t]+)(\[[ xX]\][ \t]+)?/;

/**
 * What a line break does in a line of a list: it starts the next item, and in an empty item it
 * ends the list. Null for a normal line break.
 */
export function listLineBreak(text: string, caret: number): Edit | null {
  const start = text.lastIndexOf('\n', caret - 1) + 1;
  const line = /^[^\r\n]*/.exec(text.slice(start))?.[0] ?? '';
  const found = LIST_ITEM.exec(line);
  if (!found || caret < start + found[0].length) return null;
  const [whole, space = '', mark = '', number, delimiter = '', gap = ' ', task] = found;
  // Ask the parser, because a year at the start of a line of a paragraph looks like an item, and
  // so does a line in a block of code. What comes after the line changes nothing about that.
  if (!startsItem(text.slice(0, start + line.length), start, start + whole.length)) return null;
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  if (!line.slice(whole.length).trim())
    // A blank line stays, because the next words would go on with the item before.
    return { start, end: start + line.length, text: start === 0 ? '' : newline };
  const next = number ? `${Math.min(Number(number) + 1, 999_999_999)}${delimiter}` : mark;
  return { start: caret, end: caret, text: `${newline}${space}${next}${gap}${task ? '[ ] ' : ''}` };
}

/** What can't stand in the parts of a wiki link. */
export const inLink = (words: string) =>
  words
    .replace(/[[\]|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Why a wiki link can't lead to `target`, in words for its author, or null if it can. A page that
 * nobody has written yet is fine.
 */
export function linkTargetProblem(target: string): string | null {
  const name = inLink(target);
  if (!name) return 'Say which page the link leads to.';
  if (/^(?:https?:\/\/|www\.)/i.test(name))
    return 'That’s a web address. Give the name of a page on this site.';
  const { page, section } = splitSection(name);
  if (!page && section !== undefined) return null;
  const [prefix = '', entry] = page.split('/');
  const isEntry =
    entry !== undefined &&
    (ENTRY_PREFIXES as readonly string[]).includes(prefix.trim().toLowerCase());
  const isPage = isEntry
    ? parseEntrySlug(`${prefix.trim().toLowerCase()}/${slugify(entry)}`) !== null
    : isValidPageSlug(slugify(page));
  return isPage ? null : 'No page can have this name. Try another one.';
}

/**
 * What a wiki link says to lead to a page with this title and storage slug. The title reads
 * better than the slug, if it leads to the same page.
 */
export function pageTarget(title: string, slug: string): { target: string; words: string } {
  const { page, section } = splitSection(inLink(title));
  return slugify(title) === slug && page === title && section === undefined
    ? { target: title, words: '' }
    : { target: slug, words: title };
}
