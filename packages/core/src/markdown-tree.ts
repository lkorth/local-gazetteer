/**
 * The Markdown parser for what the editor reads while someone types. It's the parser of
 * `renderMarkdown` with only the extensions that change where references and blocks are, so the
 * editor's script stays small.
 */
import type { Nodes, Root } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote';
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table';
import { gfmFootnote } from 'micromark-extension-gfm-footnote';
import { gfmTable } from 'micromark-extension-gfm-table';

export function parseMarkdown(markdown: string): Root {
  return fromMarkdown(markdown, {
    extensions: [gfmFootnote(), gfmTable()],
    mdastExtensions: [gfmFootnoteFromMarkdown(), gfmTableFromMarkdown()],
  });
}

/** Where a node starts and ends in the text. */
export function rangeOf(node: Nodes): [start: number, end: number] {
  return [node.position?.start.offset ?? -1, node.position?.end.offset ?? -1];
}
