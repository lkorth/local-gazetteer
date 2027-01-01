/**
 * Web and mail addresses in the words of a text. Readers see each of them as a link, so they are one
 * here too. The function that finds them is the one of the parser, and both always agree.
 */
import type { Mark, Node } from '@milkdown/prose/model';
import { Plugin } from '@milkdown/prose/state';
import type { Transaction } from '@milkdown/prose/state';
import { $prose, $remark } from '@milkdown/utils';
import type { Link, Parents, Root } from 'mdast';
import { gfmAutolinkLiteralFromMarkdown } from 'mdast-util-gfm-autolink-literal';
import { defaultHandlers } from 'mdast-util-to-markdown';
import type { Info, State } from 'mdast-util-to-markdown';
import { watchComposition } from './composition.js';

interface Found {
  from: number;
  to: number;
  href: string;
}

/** The addresses in some words. */
export function addressesIn(words: string): Found[] {
  if (!/@|www\.|:\/\//i.test(words)) return [];
  const children: (Link | { type: 'text'; value: string })[] = [{ type: 'text', value: words }];
  const tree: Root = { type: 'root', children: [{ type: 'paragraph', children }] };
  for (const find of gfmAutolinkLiteralFromMarkdown().transforms ?? []) find(tree);
  const found: Found[] = [];
  let at = 0;
  for (const node of children) {
    const text = node.type === 'link' ? node.children[0] : node;
    const length = text?.type === 'text' ? text.value.length : 0;
    if (node.type === 'link') found.push({ from: at, to: at + length, href: node.url });
    at += length;
  }
  return found;
}

/** True if the words of a link are its address. */
export const isItsAddress = (words: string, href: string) =>
  ['', 'http://', 'mailto:'].some((start) => start + words === href);

/** Signs that are the same in an address and in Markdown. */
const SAFE = /^[\w\-.~:/?#@!$%+,;=()]*[a-z\d/]$/i;

/**
 * True if an address can stand in the text as it is. What is next to it must not become a part of
 * it, and only words are checked for that.
 */
function canStandAlone(node: Link, parent: Parents | undefined): boolean {
  const [child] = node.children;
  const words = node.children.length === 1 && child?.type === 'text' ? child.value : '';
  if (!SAFE.test(words) || node.title || !isItsAddress(words, node.url)) return false;
  if (!parent || !['paragraph', 'heading', 'tableCell'].includes(parent.type)) return false;
  const siblings = parent.children;
  const index = siblings.indexOf(node as never);
  const [before, after] = [siblings[index - 1], siblings[index + 1]];
  if ((before && before.type !== 'text') || (after && after.type !== 'text')) return false;
  if (after && index + 2 < siblings.length && !/\s/.test(after.value)) return false;
  const start = before?.value ?? '';
  return addressesIn(start + words + (after?.value ?? '')).some(
    ({ from, to, href }) =>
      from === start.length && to === start.length + words.length && href === node.url,
  );
}

/** Writes an address as people do, without signs around it, where that reads the same. */
export const remarkAddresses = $remark(
  'remarkAddresses',
  () =>
    function () {
      const data = this.data() as { toMarkdownExtensions?: unknown[] };
      const link = (node: Link, parent: Parents | undefined, state: State, info: Info) =>
        canStandAlone(node, parent)
          ? (node.children[0] as { value: string }).value
          : defaultHandlers.link(node, parent, state, info);
      link.peek = (node: Link, parent: Parents | undefined, state: State) =>
        canStandAlone(node, parent)
          ? node.url.charAt(0)
          : defaultHandlers.link.peek(node, parent, state);
      (data.toMarkdownExtensions ??= []).push({ handlers: { link } });
    },
);

const linkOf = (node: Node): Mark | undefined =>
  node.marks.find(({ type }) => type.name === 'link');
const isCode = (node: Node) => node.marks.some(({ type }) => type.name === 'inlineCode');
const othersOf = (node: Node) => node.marks.filter(({ type }) => type.name !== 'link');
const hasSameMarks = (a: Node, b: Node) => {
  const [one, two] = [othersOf(a), othersOf(b)];
  return one.length === two.length && one.every((mark, i) => mark.eq(two[i] as Mark));
};

/** Where the links in a part of a document lead whose words are their address. */
function plainLinks(doc: Node, from: number, to: number): Set<string> {
  const links = new Set<string>();
  doc.nodesBetween(from, to, (node) => {
    const href = linkOf(node)?.attrs.href as string | undefined;
    if (href !== undefined && isItsAddress(node.text ?? '', href)) links.add(href);
  });
  return links;
}

/** True if a document has a link with these words. */
function hasLink(doc: Node, words: string, href: string): boolean {
  let found = false;
  doc.descendants((node) => {
    if (node.text === words && linkOf(node)?.attrs.href === href) found = true;
    return !found;
  });
  return found;
}

/**
 * Makes links of the addresses that a change touched, and corrects the ones whose words it changed.
 * A link that has words of its own stays as it is.
 */
export function linkAddresses(tr: Transaction, before: Node): void {
  const { doc } = tr;
  const type = doc.type.schema.marks.link;
  const start = before.content.findDiffStart(doc.content);
  const ends = before.content.findDiffEnd(doc.content);
  if (!type || start === null || !ends) return;
  // Both ends can be before the start, where the same words stand more than once.
  const end = Math.max(ends.b, start);
  const known = plainLinks(
    before,
    Math.max(0, start - 1),
    Math.min(before.content.size, Math.max(ends.a, start) + 1),
  );
  /**
   * True for a link that was its own address until someone changed its words. Another link to the
   * same place can stand next to it, with words that it had before.
   */
  const isStale = (words: string, href: string) =>
    !isItsAddress(words, href) && known.has(href) && !hasLink(before, words, href);

  const fixes: (Found & { clear: { from: number; to: number }[] })[] = [];
  /** Links that were an address, and whose words no longer are one. */
  const stale: { from: number; to: number }[] = [];
  doc.nodesBetween(Math.max(0, start - 1), Math.min(doc.content.size, end + 1), (block, pos) => {
    if (!block.isTextblock) return true;
    if (block.type.spec.code) return false;
    let run: { node: Node; from: number }[] = [];
    const finish = () => {
      const from = run[0]?.from ?? 0;
      for (const one of run) {
        const href = linkOf(one.node)?.attrs.href as string | undefined;
        if (href !== undefined && isStale(one.node.text ?? '', href))
          stale.push({ from: one.from, to: one.from + one.node.nodeSize });
      }
      for (const found of addressesIn(run.map(({ node }) => node.text).join(''))) {
        const place = { from: from + found.from, to: from + found.to, href: found.href };
        if (place.to < start || place.from > end) continue;
        const inside = run.filter(
          (one) => one.from < place.to && one.from + one.node.nodeSize > place.from,
        );
        const isDone = inside.length === 1 && linkOf(inside[0]?.node as Node);
        if (
          isDone &&
          isDone.attrs.href === place.href &&
          inside[0]?.node.nodeSize === place.to - place.from
        )
          continue;
        fixes.push({
          ...place,
          clear: inside
            .filter(({ node }) => linkOf(node))
            .map((one) => ({ from: one.from, to: one.from + one.node.nodeSize })),
        });
      }
      run = [];
    };
    block.forEach((node, offset) => {
      const href = linkOf(node)?.attrs.href as string | undefined;
      const words = node.text ?? '';
      const isOpen =
        node.isText &&
        !isCode(node) &&
        (href === undefined || isItsAddress(words, href) || isStale(words, href));
      if (!isOpen || (run[0] && !hasSameMarks(run[0].node, node))) finish();
      if (isOpen) run.push({ node, from: pos + 1 + offset });
    });
    finish();
    return false;
  });
  for (const { from, to } of stale) tr.removeMark(from, to, type);
  for (const { from, to, href, clear } of fixes) {
    for (const old of clear) tr.removeMark(old.from, old.to, type);
    tr.addMark(from, to, type.create({ href }));
  }
}

export const addressLinks = $prose(() => {
  const { handleDOMEvents, writtenSince } = watchComposition();
  return new Plugin({
    props: { handleDOMEvents },
    appendTransaction: (all, old, now) => {
      const before = writtenSince(all, old);
      if (!before) return null;
      const { tr } = now;
      linkAddresses(tr, before);
      return tr.docChanged ? tr : null;
    },
  });
});
