/**
 * What a text says, to compare two ways of writing it. Spaces and signs that readers don't see
 * don't count.
 */
import type { Node } from '@milkdown/prose/model';
import type { Nodes, Root } from 'mdast';
import { visit } from 'unist-util-visit';

interface Run {
  words: string;
  marks: string;
}

/** The runs of a paragraph as one string, with the spaces as readers see them. */
function joinRuns(runs: readonly Run[]): string {
  let out = '';
  let marks = '';
  let gap = '';
  for (const run of runs)
    for (const sign of run.words) {
      if (sign === '\n' || /[^\S\u00A0]/.test(sign)) {
        // A space belongs to no mark, and two are one.
        if (out && gap !== '\n') gap = sign === '\n' ? '\n' : ' ';
        continue;
      }
      out += gap;
      gap = '';
      if (run.marks !== marks) {
        marks = run.marks;
        out += `\u0001${marks}\u0002`;
      }
      out += sign;
    }
  return out;
}

/** A part as one string. Every kind of line break in code is the same one. */
const piece = (...parts: unknown[]) =>
  `\u0003${JSON.stringify(parts).replace(/\\r\\n?/g, '\\n')}\u0004`;

/** What one block of the editor says. An empty string for one that says nothing. */
export function shapeOf(node: Node): string {
  const { attrs } = node;
  const name = node.type.name;
  if (node.type.spec.code) return piece(name, attrs.language ?? '', node.textContent);
  if (node.isTextblock) {
    const runs: Run[] = node.children.map((child) => {
      const marks = child.marks
        .map((mark) => `${mark.type.name} ${mark.attrs.href ?? ''} ${mark.attrs.title ?? ''}`)
        .sort()
        .join();
      if (child.isText) return { words: child.text ?? '', marks };
      if (child.type.name === 'hardbreak')
        return { words: child.attrs.isInline ? ' ' : '\n', marks };
      const { value, ...others } = child.attrs as Record<string, unknown>;
      // Only a copy on the clipboard has it.
      delete others.words;
      // Two ways to write the same link are the same link.
      const seen = child.type.name === 'html' ? { value } : others;
      return { words: piece(child.type.name, seen).replace(/ /g, '\u00A0'), marks };
    });
    const words = joinRuns(runs);
    if (!words && name === 'paragraph') return '';
    return piece(name, attrs.level ?? '', words);
  }
  const parts = node.children
    .map(shapeOf)
    .filter((one, i) => one || /cell|header/.test(node.child(i).type.name));
  const about = [
    attrs.order,
    attrs.checked,
    attrs.alignment,
    attrs.label && name === 'reference_text' ? attrs.label : null,
    attrs.value,
  ];
  return piece(
    name,
    about.map((value) => value ?? null),
    parts,
  );
}

/** What a whole document says, block by block. */
export const shapesOf = (doc: Node): string[] => doc.children.map(shapeOf).filter(Boolean);

/** Adds the empty cells at the end of a row that has fewer than its table has columns. */
export function padRows(tree: Root): void {
  visit(tree, 'table', ({ children: [head, ...rows] }) => {
    const columns = head?.children.length ?? 0;
    for (const { children } of rows)
      while (children.length < columns) children.push({ type: 'tableCell', children: [] });
  });
}

/** True if readers see the same in both texts. */
export const sameMeaning = (a: Root, b: Root): boolean => meaningOf(a) === meaningOf(b);

function meaningOf(tree: Root): string {
  padRows(tree);
  const targets = new Map<string, { url: string; title?: string | null | undefined }>();
  visit(tree, 'definition', (node) => {
    if (!targets.has(node.identifier)) targets.set(node.identifier, node);
  });
  const inline = (nodes: readonly Nodes[], marks: string): Run[] =>
    nodes.flatMap((node): Run[] => {
      if (node.type === 'text') return [{ words: node.value, marks }];
      if (node.type === 'break') return [{ words: '\n', marks }];
      const target = 'identifier' in node ? targets.get(node.identifier) : undefined;
      if (node.type === 'link' || node.type === 'linkReference') {
        const { url, title } = node.type === 'link' ? node : (target ?? { url: '' });
        return inline(node.children, `${marks}link ${url} ${title ?? ''},`);
      }
      if ('children' in node) return inline(node.children as Nodes[], `${marks}${node.type},`);
      const { url = '', title = '' } = 'url' in node ? node : (target ?? {});
      const about = [
        node.type.replace('Reference', ''),
        url,
        title ?? '',
        'alt' in node ? node.alt : '',
        'value' in node ? node.value : '',
        node.type === 'footnoteReference' ? node.identifier : '',
      ];
      return [{ words: piece(...about).replace(/ /g, '\u00A0'), marks }];
    });
  const block = (node: Nodes): string => {
    if (node.type === 'definition') return '';
    if (['paragraph', 'heading', 'tableCell'].includes(node.type) && 'children' in node)
      return piece(
        node.type,
        'depth' in node ? node.depth : '',
        joinRuns(inline(node.children as Nodes[], '')),
      );
    const about = [
      'value',
      'lang',
      'meta',
      'ordered',
      'start',
      'checked',
      'align',
      'identifier',
    ].map((key) => (node as unknown as Record<string, unknown>)[key] ?? null);
    const children = 'children' in node ? (node.children as Nodes[]) : [];
    // A list gets paragraphs in its items if any of them has a blank line.
    const isLoose =
      node.type === 'list' && (node.spread || node.children.some(({ spread }) => spread));
    return piece(node.type, about, isLoose, children.map(block).filter(Boolean));
  };
  return block(tree);
}
