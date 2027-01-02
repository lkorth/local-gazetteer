/** Wiki links in the visual text: one piece, as readers see it. The pattern is the one in core. */
import { $node, $remark } from '@milkdown/utils';
import type { Root, Text } from 'mdast';
import { SKIP, visit } from 'unist-util-visit';
import { dataOf } from './data-of.js';

const WIKI_LINK = /\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/g;

interface WikiLinkNode {
  type: 'wikiLink';
  target: string;
  label: string;
  /** The spelling in the text, with its spaces. */
  value: string;
}

export function splitWikiLinks(text: string): (string | WikiLinkNode)[] {
  const parts: (string | WikiLinkNode)[] = [];
  let last = 0;
  for (const match of text.matchAll(WIKI_LINK)) {
    const [value, target = '', label = ''] = match;
    if (!target.trim()) continue;
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push({ type: 'wikiLink', target: target.trim(), label: label.trim(), value });
    last = match.index + value.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export const wikiLinkText = (target: string, label: string): string =>
  label && label !== target ? `[[${target}|${label}]]` : `[[${target}]]`;

export const remarkWikiLink = $remark(
  'remarkWikiLink',
  () =>
    function () {
      const data = this.data() as { toMarkdownExtensions?: unknown[] };
      (data.toMarkdownExtensions ??= []).push({
        handlers: {
          wikiLink: (node: WikiLinkNode, _parent: unknown, state: { stack: string[] }) => {
            const text = node.value.replace(/\\/g, '\\\\');
            // In a table, a plain `|` would start the next cell.
            return state.stack.includes('tableCell') ? text.replace(/\|/g, '\\|') : text;
          },
        },
      });
      return (tree) => {
        visit(tree as Root, (node, index, parent) => {
          if (node.type === 'link' || node.type === 'linkReference') return SKIP;
          if (node.type !== 'text' || !parent || index === undefined) return;
          const parts = splitWikiLinks(node.value);
          if (parts.every((part) => typeof part === 'string')) return;
          const nodes = parts.map((part) =>
            typeof part === 'string' ? ({ type: 'text', value: part } as Text) : part,
          );
          parent.children.splice(index, 1, ...(nodes as typeof parent.children));
          return [SKIP, index + nodes.length];
        });
      };
    },
);

export const wikiLinkNode = $node('wiki_link', () => ({
  group: 'inline',
  inline: true,
  atom: true,
  attrs: { target: { default: '' }, label: { default: '' }, value: { default: '' } },
  parseDOM: [
    {
      tag: 'span[data-wiki-link]',
      getAttrs: (dom) => {
        const { wikiLink = '', label = '' } = dataOf(dom);
        return { target: wikiLink, label, value: wikiLinkText(wikiLink, label) };
      },
    },
  ],
  toDOM: ({ attrs }) => {
    const { target, label } = attrs as { target: string; label: string };
    return [
      'span',
      { class: 'visual-wiki-link', role: 'link', 'data-wiki-link': target, 'data-label': label },
      label || target,
    ];
  },
  leafText: ({ attrs }) => String(attrs.label || attrs.target),
  parseMarkdown: {
    match: ({ type }) => type === 'wikiLink',
    runner: (state, node, type) => {
      const { target, label, value } = node as unknown as WikiLinkNode;
      state.addNode(type, { target, label, value });
    },
  },
  toMarkdown: {
    match: ({ type }) => type.name === 'wiki_link',
    runner: (state, { attrs }) => {
      state.addNode('wikiLink', undefined, attrs.value as string);
    },
  },
}));
