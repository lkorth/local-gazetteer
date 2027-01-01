/**
 * A block of HTML or a comment in the Markdown. Readers never see it, and words right next to it
 * would become part of it. So it's one piece that nobody types into.
 */
import { $node, $remark } from '@milkdown/utils';
import type { Root } from 'mdast';
import { visit } from 'unist-util-visit';
import { dataOf } from './data-of.js';

const HOLDS_BLOCKS = new Set(['root', 'blockquote', 'listItem']);

export const remarkHtmlBlock = $remark(
  'remarkHtmlBlock',
  () =>
    function () {
      const data = this.data() as { toMarkdownExtensions?: unknown[] };
      (data.toMarkdownExtensions ??= []).push({
        handlers: { htmlBlock: ({ value }: { value: string }) => value },
      });
      return (tree) => {
        visit(tree as Root, 'html', (node, _, parent) => {
          if (parent && HOLDS_BLOCKS.has(parent.type))
            (node as { type: string }).type = 'htmlBlock';
        });
      };
    },
);

export const htmlBlockNode = $node('html_block', () => ({
  group: 'block',
  atom: true,
  attrs: { value: { default: '' } },
  parseDOM: [
    {
      tag: 'div[data-html-block]',
      getAttrs: (dom) => ({ value: dataOf(dom).htmlBlock ?? '' }),
    },
  ],
  toDOM: ({ attrs }) => [
    'div',
    { class: 'visual-html', 'data-html-block': attrs.value as string },
    attrs.value as string,
  ],
  parseMarkdown: {
    match: ({ type }) => type === 'htmlBlock',
    runner: (state, node, type) => {
      state.addNode(type, { value: node.value as string });
    },
  },
  toMarkdown: {
    match: ({ type }) => type.name === 'html_block',
    runner: (state, { attrs }) => {
      state.addNode('htmlBlock', undefined, attrs.value as string);
    },
  },
}));
