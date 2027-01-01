/** How the visual text behaves, apart from what Milkdown does by itself. */
import { commandsCtx } from '@milkdown/core';
import {
  findLink,
  liftListItemCommand,
  linkSchema,
  sinkListItemCommand,
} from '@milkdown/preset-commonmark';
import { setBlockType } from '@milkdown/prose/commands';
import { InputRule } from '@milkdown/prose/inputrules';
import type { Node } from '@milkdown/prose/model';
import { Plugin } from '@milkdown/prose/state';
import type { EditorState, Transaction } from '@milkdown/prose/state';
import { isHistoryTransaction } from '@milkdown/prose/history';
import { $inputRule, $prose } from '@milkdown/utils';
import { WHOLE_TEXT, watchComposition } from './composition.js';
import { sameLabel } from '../shared.js';
import { splitWikiLinks } from './wiki-link.js';

/** Blocks that a cursor can leave at their end. After any other one, there has to be a line. */
const HAS_WAY_OUT = new Set(['paragraph', 'heading', 'bullet_list', 'ordered_list', 'blockquote']);

/** Where the text needs an empty line to write in, or null if it has one. */
export function missingLine(doc: Node): number | null {
  let end = 0;
  let last: Node | null = null;
  doc.forEach((node, offset) => {
    if (node.type.name === 'reference_text') return;
    last = node;
    end = offset + node.nodeSize;
  });
  return last && HAS_WAY_OUT.has((last as Node).type.name) ? null : end;
}

/** The document with a line to write in at its end. Every other block stays the same one. */
export function withLine(doc: Node): Node {
  const at = missingLine(doc);
  const line = doc.type.schema.nodes.paragraph?.create();
  if (at === null || !line) return doc;
  const nodes: Node[] = [];
  let end = 0;
  for (const node of doc.children) {
    if (end === at) nodes.push(line);
    nodes.push(node);
    end += node.nodeSize;
  }
  if (end === at) nodes.push(line);
  return doc.type.create(doc.attrs, nodes);
}

interface References {
  texts: Node[];
  marked: Set<string>;
}

function referencesOf(doc: Node): References {
  const found: References = { texts: [], marked: new Set() };
  doc.descendants((node) => {
    if (node.type.name === 'reference_text') found.texts.push(node);
    if (node.type.name === 'reference_mark') found.marked.add(sameLabel(String(node.attrs.label)));
  });
  return found;
}

/** True if readers would see anything. */
const showsAnything = (doc: Node) => {
  let found = false;
  doc.descendants((node) => {
    if (node.isText || (node.isAtom && node.type.name !== 'reference_text')) found = true;
    return !found;
  });
  return found;
};

/**
 * The references that a change took away by accident. Nobody sees them in the text, so a selection
 * can hold one without a sign of it. One goes only together with all of its marks.
 */
export function lostReferences(before: Node, now: Node): Node[] {
  const [old, kept] = [referencesOf(before), referencesOf(now)];
  if (old.texts.length <= 0 || !showsAnything(now)) return [];
  const left = [...kept.texts];
  return old.texts.filter((node) => {
    const at = left.findIndex((one) => one.eq(node));
    if (at >= 0) {
      left.splice(at, 1);
      return false;
    }
    const label = sameLabel(String(node.attrs.label));
    if (kept.texts.some((one) => sameLabel(String(one.attrs.label)) === label)) return false;
    return kept.marked.has(label) || !old.marked.has(label);
  });
}

/** Words that readers see as a link to a page, with the nodes that show the link here too. */
export function pageLinksIn(doc: Node): { from: number; to: number; nodes: Node[] }[] {
  const found: { from: number; to: number; nodes: Node[] }[] = [];
  const link = doc.type.schema.nodes.wiki_link;
  doc.descendants((node, pos, parent) => {
    if (!node.isText || !link || !node.text?.includes(']]') || parent?.type.spec.code) return;
    if (!canHoldPageLink(node)) return;
    const parts = splitWikiLinks(node.text);
    if (parts.every((part) => typeof part === 'string')) return;
    const nodes = parts.map((part) =>
      typeof part === 'string'
        ? doc.type.schema.text(part, node.marks)
        : link.create(
            { target: part.target, label: part.label, value: part.value },
            null,
            node.marks,
          ),
    );
    found.push({ from: pos, to: pos + node.nodeSize, nodes });
  });
  return found;
}

/** In code and in another link, two brackets are words. */
export const canHoldPageLink = (node: Node) =>
  !node.marks.some(({ type }) => type.name === 'link' || type.name === 'inlineCode');

/** Puts the links of `pageLinksIn` into a document. */
function showPageLinks(tr: Transaction): void {
  for (const { from, to, nodes } of pageLinksIn(tr.doc).reverse()) tr.replaceWith(from, to, nodes);
}

/**
 * A link can't hold another one. Readers would see the signs of a page link inside a web link, so
 * the page link becomes its words there.
 */
function unwrapPageLinks(tr: Transaction): void {
  const inside: { node: Node; pos: number }[] = [];
  tr.doc.descendants((node, pos) => {
    if (node.type.name === 'wiki_link' && !canHoldPageLink(node)) inside.push({ node, pos });
  });
  for (const { node, pos } of inside.reverse()) {
    const words = String(node.attrs.label || node.attrs.target);
    tr.replaceWith(pos, pos + 1, tr.doc.type.schema.text(words, node.marks));
  }
}

/** Keeps what the author can't see from going wrong. */
export const keepWhole = $prose(() => {
  const { handleDOMEvents, writtenSince } = watchComposition();
  return new Plugin({
    props: { handleDOMEvents },
    appendTransaction: (all, old, now) => {
      const { tr } = now;
      const isWritten = writtenSince(all, old) !== null;
      if (!isWritten && !all.some((one) => one.docChanged)) return null;
      if (!all.some((one) => isHistoryTransaction(one) || one.getMeta(WHOLE_TEXT))) {
        for (const node of lostReferences(old.doc, now.doc)) tr.insert(tr.doc.content.size, node);
        if (isWritten) {
          unwrapPageLinks(tr);
          showPageLinks(tr);
        }
      }
      const line = missingLine(tr.doc);
      const paragraph = now.schema.nodes.paragraph?.create();
      if (line !== null && paragraph) tr.insert(line, paragraph);
      return tr.docChanged ? tr : null;
    },
  });
});

/**
 * The level of the larger one of the two headings. The title of the page is its first heading, so
 * the site lowers all headings of a text that starts with a first one.
 */
export function topLevel(doc: Node): 1 | 2 {
  let first: { level: number; isOutside: boolean } | null = null;
  doc.descendants((node, _pos, parent) => {
    if (first === null && node.type.name === 'heading')
      first = { level: Number(node.attrs.level), isOutside: parent === doc };
    return first === null;
  });
  const found = first as { level: number; isOutside: boolean } | null;
  return found?.level === 1 && found.isOutside ? 1 : 2;
}

/** `#` and `##` start a heading, and `###` a smaller one, as the two tools do. */
export const headingRule = $inputRule(
  () =>
    new InputRule(/^(#{1,6})\s$/, (state, match, start, end) => {
      const { heading } = state.schema.nodes;
      const $start = state.doc.resolve(start);
      if (
        !heading ||
        !$start.node(-1).canReplaceWith($start.index(-1), $start.indexAfter(-1), heading)
      )
        return null;
      const level = topLevel(state.doc) + ((match[1]?.length ?? 0) > 2 ? 1 : 0);
      return state.tr.delete(start, end).setBlockType(start, start, heading, { level });
    }),
);

/** The keys that Milkdown has no use for, or another one. They come before its own. */
export const keys = $prose(
  (ctx) =>
    new Plugin({
      props: {
        handleDOMEvents: {
          // Tab leaves the text, also in a list or a table, or nobody gets out without a mouse.
          keydown: (_, event) => event.key === 'Tab',
        },
        handleKeyDown: (view, event) => {
          const { state } = view;
          const { $from, empty } = state.selection;
          const isCommand = (event.ctrlKey || event.metaKey) && !event.altKey;
          // Outside a list, they go back and forward in some browsers.
          const isInList = Array.from({ length: $from.depth }, (_, i) => $from.node(i + 1)).some(
            ({ type }) => type.name === 'list_item',
          );
          if (isCommand && isInList && (event.key === ']' || event.key === '[')) {
            const command = event.key === ']' ? sinkListItemCommand : liftListItemCommand;
            ctx.get(commandsCtx).call(command.key);
            return true;
          }
          const isStart = empty && $from.parentOffset === 0;
          const { paragraph } = state.schema.nodes;
          if (
            event.key === 'Backspace' &&
            isStart &&
            paragraph &&
            $from.parent.type.name === 'heading'
          )
            return setBlockType(paragraph)(state, view.dispatch);
          return false;
        },
      },
    }),
);

/** The web link around the cursor or the selection. */
export const webLinkAt = (ctx: Parameters<typeof linkSchema.type>[0], state: EditorState) =>
  findLink(state, linkSchema.type(ctx));
