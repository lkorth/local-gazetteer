/**
 * References in the visual text. A mark is one piece. The reference itself keeps its Markdown and
 * shows only its place, because people change it with the form and the list below the text.
 */
import { $node, $remark } from '@milkdown/utils';
import type { Root, Text } from 'mdast';
import { SKIP, visit } from 'unist-util-visit';
import { dataOf } from './data-of.js';

interface ReferenceTextNode {
  type: 'referenceText';
  label: string;
  value: string;
}

/** A mark without its reference. The parser leaves it as words, and the author has to see it. */
const UNKNOWN_MARK = /\[\^([^[\]\\\s]+)\]/g;

export const remarkReferences = $remark(
  'remarkReferences',
  () =>
    function () {
      const data = this.data() as { toMarkdownExtensions?: unknown[] };
      (data.toMarkdownExtensions ??= []).push({
        handlers: {
          referenceText: (node: ReferenceTextNode) => `[^${node.label}]: ${node.value}`,
          referenceMark: (node: { label: string }) => `[^${node.label}]`,
        },
      });
      return (tree, file) => {
        const source = String(file.value);
        const slice = (node: Root['children'][number]) =>
          source.slice(node.position?.start.offset, node.position?.end.offset);
        visit(tree as Root, (node, index, parent) => {
          if (!parent || index === undefined || !node.position) return;
          if (node.type === 'footnoteDefinition') {
            // The label as written, because the parser's has the escapes read.
            const [start = '', label = ''] =
              /^\[\^((?:\\.|[^\]\\])+)\]:[ \t]*/.exec(slice(node)) ?? [];
            const value = slice(node).slice(start.length);
            parent.children[index] = {
              type: 'referenceText',
              label,
              value,
              position: node.position,
            } as never;
            return SKIP;
          }
          if (node.type === 'footnoteReference') {
            node.label = slice(node).slice(2, -1);
            return SKIP;
          }
          // With a backslash or an entity in it, the words aren't the ones in the text.
          if (node.type !== 'text' || slice(node) !== node.value) return;
          const parts: unknown[] = [];
          let last = 0;
          for (const { index: at, 0: whole, 1: label } of node.value.matchAll(UNKNOWN_MARK)) {
            if (at > last) parts.push({ type: 'text', value: node.value.slice(last, at) });
            parts.push({ type: 'footnoteReference', label, identifier: label });
            last = at + whole.length;
          }
          if (!parts.length) return;
          if (last < node.value.length)
            parts.push({ type: 'text', value: node.value.slice(last) } satisfies Text);
          parent.children.splice(index, 1, ...(parts as typeof parent.children));
          return [SKIP, index + parts.length];
        });
      };
    },
);

/** The mark in the text. `reference-numbers.ts` shows its number. */
export const referenceMark = $node('reference_mark', () => ({
  group: 'inline',
  inline: true,
  atom: true,
  attrs: {
    label: { default: '' },
    /** What the reference says, only while the mark is on its way through the clipboard. */
    words: { default: null },
  },
  parseDOM: [
    {
      tag: 'sup[data-reference]',
      getAttrs: (dom) => {
        const { reference = '', words = null } = dataOf(dom);
        return { label: reference, words };
      },
    },
  ],
  toDOM: ({ attrs }) => [
    'sup',
    {
      'data-reference': attrs.label as string,
      ...(attrs.words !== null && { 'data-words': attrs.words as string }),
    },
    `[${attrs.label}]`,
  ],
  leafText: ({ attrs }) => `[${attrs.label}]`,
  parseMarkdown: {
    match: ({ type }) => type === 'footnoteReference',
    runner: (state, node, type) => {
      state.addNode(type, { label: (node.label ?? node.identifier) as string });
    },
  },
  toMarkdown: {
    match: ({ type }) => type.name === 'reference_mark',
    runner: (state, { attrs }) => {
      state.addNode('referenceMark', undefined, undefined, { label: attrs.label as string });
    },
  },
}));

export const referenceText = $node('reference_text', () => ({
  group: 'block',
  atom: true,
  selectable: false,
  draggable: false,
  attrs: { label: { default: '' }, value: { default: '' } },
  parseDOM: [
    {
      tag: 'div[data-reference-text]',
      getAttrs: (dom) => {
        const { referenceText: label = '', value = '' } = dataOf(dom);
        return { label, value };
      },
    },
  ],
  toDOM: ({ attrs }) => [
    'div',
    {
      class: 'visual-reference-text',
      'data-reference-text': attrs.label as string,
      'data-value': attrs.value as string,
    },
  ],
  parseMarkdown: {
    match: ({ type }) => type === 'referenceText',
    runner: (state, node, type) => {
      const { label, value } = node as unknown as ReferenceTextNode;
      state.addNode(type, { label, value });
    },
  },
  toMarkdown: {
    match: ({ type }) => type.name === 'reference_text',
    runner: (state, { attrs }) => {
      state.addNode('referenceText', undefined, attrs.value as string, {
        label: attrs.label as string,
      });
    },
  },
}));
