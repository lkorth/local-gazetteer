/** The link to a page that the editor puts into the Markdown of a page. */
import type { Nodes, Root } from 'mdast';
import { visit } from 'unist-util-visit';
import { parseMarkdown, rangeOf } from './markdown-tree.js';
import { outside, pastSign, places, reading, readReferences } from './references.js';
import type { Edit } from './text-edits.js';
import { applyEdits, inLink } from './text-edits.js';

/** A name that no page and no text has, to try a place with. */
const PROBE = '[[\uE000]]';

function isInTable(tree: Root, at: number): boolean {
  let found = false;
  visit(tree, 'table', (node: Nodes) => {
    const [start, end] = rangeOf(node);
    if (start <= at && at <= end) found = true;
  });
  return found;
}

/** True if a link in place of the text from `start` to `end` leaves everything else as it was. */
function fits(text: string, start: number, end: number): boolean {
  const without = parseMarkdown(applyEdits(text, [{ start, end, text: '' }]));
  const probed = parseMarkdown(applyEdits(text, [{ start, end, text: PROBE }]));
  return reading(probed, { drop: PROBE }) === reading(without, {});
}

/**
 * A wiki link in place of the text from `start` to `end`. `target` names a page or an entry, and
 * `words` show in place of its name if there are any. In a table, the `|` takes a backslash, or it
 * would start the next cell.
 *
 * Spaces around a selection stay outside the link. A selection that takes part of another link,
 * of code or of a mark stays as it is, and the link goes after it. A cursor moves as it does for a
 * reference. Null if the text has no place for a link.
 */
export function wikiLinkEdit(
  text: string,
  start: number,
  end: number,
  target: string,
  words: string,
): Edit | null {
  const read = readReferences(text);
  const [page, shown] = [inLink(target), inLink(words)];
  const link = (from: number, to: number): Edit => {
    const bar = isInTable(read.tree, from) ? '\\|' : '|';
    const label = shown && shown !== page ? `${bar}${shown}` : '';
    return { start: from, end: to, text: `[[${page}${label}]]` };
  };

  const selected = text.slice(start, end);
  if (selected.trim() && !selected.trim().includes('\n')) {
    const from = pastSign(text, start + selected.length - selected.trimStart().length);
    const to = start + selected.trimEnd().length;
    const isWhole = (at: number) => outside(text, read, at) === at;
    if (from < to && isWhole(from) && isWhole(to) && fits(text, from, to)) return link(from, to);
  }
  for (const at of places(text, read, end, true)) if (fits(text, at, at)) return link(at, at);
  return null;
}
