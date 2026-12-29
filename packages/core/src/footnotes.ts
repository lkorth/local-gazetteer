import type { FootnoteDefinition, Nodes, Root } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { CONTINUE, SKIP, visit } from 'unist-util-visit';

/**
 * Everything that could be a footnote reference, also in code or after a backslash. The label
 * follows the parser: no spaces, no bare brackets, at most 999 characters.
 */
const POSSIBLE_REFERENCE = /\[\^((?:\\[[\]\\]|\\(?![[\]\\])|[^[\]\\\s]){1,999})\]/g;

const parser = unified().use(remarkParse).use(remarkGfm);

/**
 * Mistakes in the footnotes of a Markdown text: a reference without a definition, a definition
 * that no reader sees because nothing refers to it, and a second definition with the same name.
 */
export function footnoteProblems(markdown: string): string[] {
  const tree = parser.parse(markdown);
  const definitions: FootnoteDefinition[] = [];
  const byId = new Map<string, FootnoteDefinition>();
  visit(tree, 'footnoteDefinition', (node) => {
    definitions.push(node);
    // Readers see the first of two definitions with the same name.
    if (!byId.has(node.identifier)) byId.set(node.identifier, node);
  });

  const problems = undefinedReferences(markdown, tree, byId).map(
    (label) =>
      `the footnote [^${label}] has no definition: add a line that starts with [^${label}]:`,
  );

  // A definition can refer to other ones. The loop also visits what it adds to the set.
  const used = new Set(referencesIn(tree));
  for (const id of used) {
    const definition = byId.get(id);
    if (definition) for (const next of referencesIn(definition)) used.add(next);
  }
  for (const definition of definitions) {
    const { identifier, label } = definition;
    if (byId.get(identifier) !== definition)
      problems.push(`the footnote [^${label}] is defined more than once: only the first one shows`);
    else if (!used.has(identifier))
      problems.push(
        `nothing in the text refers to the footnote [^${label}], so it doesn't show: add the reference or remove the definition`,
      );
  }
  return problems;
}

/** The identifiers that a node refers to, without those in the definitions inside it. */
function referencesIn(root: Nodes): string[] {
  const identifiers: string[] = [];
  visit(root, (node) => {
    if (node.type === 'footnoteDefinition' && node !== root) return SKIP;
    if (node.type === 'footnoteReference') identifiers.push(node.identifier);
    return CONTINUE;
  });
  return identifiers;
}

/**
 * The labels of the references without a definition, each once, in the order of the text.
 *
 * The parser leaves such a reference as plain text, and there it looks the same as brackets
 * after a backslash. So this parses the text again below a definition for every possible
 * reference. What is a reference only then is one that lacks its definition.
 */
function undefinedReferences(
  markdown: string,
  tree: Root,
  defined: ReadonlyMap<string, unknown>,
): string[] {
  const labels = new Set([...markdown.matchAll(POSSIBLE_REFERENCE)].map((match) => match[1]));
  // The second parse is slow, and most texts have every definition.
  if ([...labels].every((label) => label !== undefined && defined.has(label.toLowerCase())))
    return [];
  // The line keeps an indented start of the text out of the last definition.
  const added = `${[...labels].map((label) => `[^${label}]: x\n\n`).join('')}***\n\n`;

  const missing = new Map<string, string>();
  const links = linkRanges(tree);
  visit(parser.parse(added + markdown), 'footnoteReference', (node) => {
    const [start, end] = rangeOf(node);
    if (defined.has(node.identifier) || missing.has(node.identifier)) return;
    const label = markdown.slice(start - added.length + 2, end - added.length - 1);
    if (!isLinkSyntax(links, start - added.length, end - added.length))
      missing.set(node.identifier, label);
  });
  return [...missing.values()];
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

function rangeOf(node: Nodes): Range {
  return [node.position?.start.offset ?? -1, node.position?.end.offset ?? -1];
}
