/**
 * Where the references of a text are, also those without a definition. It takes the parser as an
 * argument, so the editor's script can use a small one.
 */
import type { Root } from 'mdast';
import { visit } from 'unist-util-visit';
import { rangeOf } from './markdown-tree.js';

/**
 * Everything that could be a footnote reference, also in code or after a backslash. The label
 * follows the parser: no spaces, no bare brackets, at most 999 characters.
 */
const POSSIBLE_REFERENCE = /\[\^((?:\\[[\]\\]|\\(?![[\]\\])|[^[\]\\\s]){1,999})\]/g;

/** The labels of everything that could be a reference, also in code. */
export const possibleLabels = (markdown: string): Set<string> =>
  new Set([...markdown.matchAll(POSSIBLE_REFERENCE)].map((match) => match[1] ?? ''));

/** A place in a text that names a footnote: `[^label]`, with or without a definition. */
export interface FootnoteMark {
  /** The same for every way to write the label, as the parser compares them. */
  id: string;
  /** The label as written here. */
  label: string;
  start: number;
  end: number;
}

/**
 * Every reference of a text, in the order of the text. `tree` is the parse of `markdown`, and
 * `defined` has the identifiers of its definitions.
 *
 * The parser leaves a reference without a definition as plain text, and there it looks the same
 * as brackets after a backslash. So if there's one, this parses the text again below a definition
 * for every possible reference. What is a reference only then is one that lacks its definition.
 */
export function footnoteMarks(
  markdown: string,
  tree: Root,
  defined: ReadonlySet<string>,
  parse: (markdown: string) => Root,
): FootnoteMark[] {
  const labels = possibleLabels(markdown);
  // The second parse is slow, and most texts have every definition.
  const isComplete = [...labels].every((label) => defined.has(label.toLowerCase()));
  // The line keeps an indented start of the text out of the last definition.
  const added = isComplete
    ? ''
    : `${[...labels].map((label) => `[^${label}]: x\n\n`).join('')}***\n\n`;

  const marks: FootnoteMark[] = [];
  const links = linkRanges(tree);
  visit(added ? parse(added + markdown) : tree, 'footnoteReference', (node) => {
    const [from, to] = rangeOf(node);
    const [start, end] = [from - added.length, to - added.length];
    if (start < 0 || (!defined.has(node.identifier) && isLinkSyntax(links, start, end))) return;
    const label = markdown.slice(start + 2, end - 1);
    marks.push({ id: node.identifier, label, start, end });
  });
  return marks;
}

type Range = readonly [start: number, end: number];

/** A link or an image, with the range of its text. An image has none. */
interface LinkRange {
  whole: Range;
  text?: Range;
}

function linkRanges(tree: Root): LinkRange[] {
  const ranges: LinkRange[] = [];
  visit(tree, (node) => {
    if (node.type === 'image' || node.type === 'imageReference')
      ranges.push({ whole: rangeOf(node) });
    if (node.type !== 'link' && node.type !== 'linkReference') return;
    const first = node.children[0];
    const last = node.children.at(-1);
    const text: { text?: Range } =
      first && last ? { text: [rangeOf(first)[0], rangeOf(last)[1]] } : {};
    ranges.push({ whole: rangeOf(node), ...text });
  });
  return ranges;
}

/**
 * True for the brackets or the address of a link, as in `[^1](/elm-park)`. Without a definition
 * that is a link with the text "^1". A reference inside the text of a link is a real one.
 */
function isLinkSyntax(links: readonly LinkRange[], start: number, end: number): boolean {
  const contains = (range: Range) => range[0] <= start && end <= range[1];
  return links.some(({ whole, text }) => contains(whole) && !(text && contains(text)));
}
