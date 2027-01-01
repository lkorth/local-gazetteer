import type { FootnoteDefinition, Nodes, Root } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { CONTINUE, SKIP, visit } from 'unist-util-visit';
import type { FootnoteMark } from './footnote-marks.js';
import { footnoteMarks, possibleLabels } from './footnote-marks.js';
import { rangeOf } from './markdown-tree.js';

const parser = unified().use(remarkParse).use(remarkGfm);
const parse = (markdown: string): Root => parser.parse(markdown);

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

/**
 * Where a text refers to footnotes and where it defines them, in the order of the text. It also finds
 * the references without a definition, which readers see as plain text.
 */
export function footnotesIn(markdown: string): {
  references: FootnoteMark[];
  definitions: FootnoteMark[];
} {
  if (!possibleLabels(markdown).size) return { references: [], definitions: [] };
  const tree = parser.parse(markdown);
  const definitions: FootnoteMark[] = [];
  visit(tree, 'footnoteDefinition', (node) => {
    const [start, end] = rangeOf(node);
    // A label can have a bracket only after a backslash.
    const label = /^\[\^((?:\\.|[^\]\\])+)\]/.exec(markdown.slice(start))?.[1] ?? '';
    definitions.push({ id: node.identifier, label, start, end });
  });
  const defined = new Set(definitions.map(({ id }) => id));
  return { references: footnoteMarks(markdown, tree, defined, parse), definitions };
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

/** The labels of the references without a definition, each once, in the order of the text. */
function undefinedReferences(
  markdown: string,
  tree: Root,
  defined: ReadonlyMap<string, unknown>,
): string[] {
  const missing = new Map<string, string>();
  for (const { id, label } of footnoteMarks(markdown, tree, new Set(defined.keys()), parse))
    if (!defined.has(id) && !missing.has(id)) missing.set(id, label);
  return [...missing.values()];
}
