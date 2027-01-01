/**
 * What the visual editor knows of Markdown: the nodes, and how they are read and written. It needs
 * no page, so the tests run every text through the same code.
 */
import {
  Editor,
  parserCtx,
  preserveSourceCtx,
  remarkCtx,
  remarkStringifyOptionsCtx,
  schemaCtx,
  sourceParserCtx,
} from '@milkdown/core';
import type { Ctx, MilkdownPlugin } from '@milkdown/ctx';
import * as commonmark from '@milkdown/preset-commonmark';
import * as gfm from '@milkdown/preset-gfm';
import type { Node } from '@milkdown/prose/model';
import { SerializerState } from '@milkdown/transformer';
import { $ctx, $remark } from '@milkdown/utils';
import type { Root } from 'mdast';
import { visit } from 'unist-util-visit';
import { addressLinks, remarkAddresses } from './addresses.js';
import { htmlBlockNode, remarkHtmlBlock } from './html-block.js';
import { padRows, sameMeaning, shapeOf, shapesOf } from './meaning.js';
import { referenceMark, referenceText, remarkReferences } from './reference-nodes.js';
import type { Loaded, SourceText, WriteBlocks, Written } from './source-text.js';
import { isEmptyParagraph } from './source-text.js';
import { remarkWikiLink, wikiLinkNode } from './wiki-link.js';

/** These change the document on their own, and only its author may do that. */
const QUIET = new Set<MilkdownPlugin>(
  [
    commonmark.codeLineEndPlugin,
    commonmark.hardbreakClearMarkPlugin,
    commonmark.headingBreakPlugin,
    commonmark.syncHeadingIdPlugin,
    commonmark.syncListOrderPlugin,
  ].flat(),
);

/** It writes an empty paragraph as `<br />`, and our pages drop HTML. */
const EMPTY_LINES = new Set<MilkdownPlugin>([commonmark.remarkPreserveEmptyLinePlugin].flat());

/** References have nodes of their own. */
const FOOTNOTES = new Set<MilkdownPlugin>(
  [gfm.footnoteDefinitionSchema, gfm.footnoteReferenceSchema, gfm.footnotePlugin].flat(),
);

/** The title of a picture comes from its description otherwise, for example after a copy. */
const imageSchema = commonmark.imageSchema.extendSchema((before) => (ctx) => ({
  ...before(ctx),
  parseDOM: [
    {
      tag: 'img[src]',
      getAttrs: (dom) => {
        const get = (name: string) => (dom as Element).getAttribute(name) ?? '';
        return { src: get('src'), alt: get('alt'), title: get('title') };
      },
    },
  ],
}));

interface Notes {
  hasOddTable: boolean;
  /** Link definitions, which are no block of the document. */
  definitions: string[];
}

/** What the last text that the parser read has apart from its blocks. */
const notesCtx = $ctx<Notes, 'visualNotes'>({ hasOddTable: false, definitions: [] }, 'visualNotes');

const remarkNotes = $remark('remarkNotes', (ctx) => () => (tree, file) => {
  const root = tree as Root;
  const source = String(file.value);
  ctx.set(notesCtx.key, {
    hasOddTable: hasOddTable(root),
    definitions: root.children
      .filter((node) => node.type === 'definition')
      .map((node) => source.slice(node.position?.start.offset, node.position?.end.offset)),
  });
});

/** Gives a short row the empty cells that readers see. */
const remarkShortRows = $remark('remarkShortRows', () => () => (tree) => padRows(tree as Root));

export function makeEditor(): Editor {
  return Editor.make()
    .config((ctx) => {
      ctx.set(preserveSourceCtx, true);
      ctx.update(remarkStringifyOptionsCtx, (options) => ({
        ...options,
        bullet: '-' as const,
        rule: '-' as const,
        listItemIndent: 'one' as const,
      }));
    })
    .use(commonmark.schema)
    .use(notesCtx)
    .use([remarkNotes, remarkReferences, remarkHtmlBlock, remarkShortRows].flat())
    .use(commonmark.remarkPlugins.filter((plugin) => !EMPTY_LINES.has(plugin)))
    .use(commonmark.prosePlugins.filter((plugin) => !QUIET.has(plugin)))
    .use(gfm.schema.filter((plugin) => !FOOTNOTES.has(plugin)))
    .use(gfm.remarkPlugins as MilkdownPlugin[])
    .use(gfm.prosePlugins.filter((plugin) => !FOOTNOTES.has(plugin)))
    .use(imageSchema)
    .use([remarkWikiLink, remarkAddresses].flat())
    .use([referenceMark, referenceText, htmlBlockNode, wikiLinkNode])
    .use(commonmark.remarkUnsupportedPlugin)
    .use(addressLinks);
}

/** Writes blocks with the serializer of Milkdown. */
export function blockWriter(ctx: Ctx): WriteBlocks {
  const schema = ctx.get(schemaCtx);
  const serialize = SerializerState.createSegmenter(schema, ctx.get(remarkCtx));
  const document = (nodes: readonly Node[]) => schema.topNodeType.create(null, [...nodes]);
  return (nodes) => {
    const { segments } = serialize(document(nodes));
    const writers = segments?.nodes;
    if (segments && writers) {
      let at = 0;
      return nodes.map((node) => (writers[at] === node ? (segments.texts[at++] ?? '') : ''));
    }
    return nodes.map((node) => serialize(document([node])).full.replace(/\n$/, ''));
  };
}

/** Keeps two lists from becoming one. */
const APART = '\n\n<!-- -->\n\n';

/**
 * Reads a Markdown text. Null if the editor can't write it again without a change to what readers
 * see, or if it can't tell which block came from which part of the text.
 */
export function readMarkdown(
  ctx: Ctx,
  write: WriteBlocks,
  markdown: string,
): (Loaded & { doc: Node }) | null {
  const { doc, source } = ctx.get(sourceParserCtx)(markdown);
  const nodes = doc.children.filter((node) => !isEmptyParagraph(node));
  const places = source?.blocks ?? null;
  if (!places || places.length !== nodes.length || places.some((place) => place === null)) {
    // A text without words has no blocks.
    if (markdown.trim() || nodes.length) return null;
    return { source: markdown, doc, nodes: [], places: [] };
  }
  const { hasOddTable, definitions } = ctx.get(notesCtx.key);
  if (hasOddTable) return null;
  // Every block could be the next one that its author changes. So all of them are tried, and the
  // ones that come out in another way have to say the same.
  const old: string[] = [...definitions];
  const now: string[] = [...definitions];
  write(nodes).forEach((text, i) => {
    const place = places[i];
    const source = markdown.slice(place?.from, place?.to);
    // The mark of a reference is only one if the text has the reference too.
    if (text === source && nodes[i]?.type.name !== 'reference_text') return;
    old.push(source);
    now.push(text);
  });
  const remark = ctx.get(remarkCtx);
  const parse = (blocks: string[]) => remark.parse(blocks.join(APART)) as Root;
  if (!sameMeaning(parse(old), parse(now))) return null;
  return { source: markdown, doc, nodes, places: places as Loaded['places'] };
}

/**
 * A table that the editor would repair: one without rows, or with a row that has more cells than the
 * table has columns. Readers don't see those.
 */
function hasOddTable(tree: Root): boolean {
  let found = false;
  visit(tree, 'table', ({ children: [head, ...rows] }) => {
    const columns = head?.children.length ?? 0;
    if (!rows.length || rows.some((row) => row.children.length > columns)) found = true;
  });
  return found;
}

export interface Settled extends Written {
  /** The first block that reads differently from what its author sees, or null. */
  problem: Node | null;
}

/**
 * Writes the document, and reads the result to check it. A block that kept its Markdown can read
 * differently next to a new one: two lists become one, and code without an end takes in what comes
 * after it. Then the first such block is written anew, next all of them, and last the ones around them.
 */
export function settle(ctx: Ctx, text: SourceText, doc: Node): Settled {
  const undo: (() => void)[] = [];
  let problem: Node | null = null;
  for (const reach of [0, 1, 2]) {
    const written = text.write(doc);
    const meant = written.nodes.map(shapeOf);
    const read = shapesOf(parseDocument(ctx, written.markdown));
    let start = 0;
    while (start < meant.length && meant[start] === read[start]) start++;
    if (start === meant.length && read.length === meant.length)
      return { ...written, problem: null };
    let end = 0;
    while (end < meant.length - start && meant.at(-1 - end) === read.at(-1 - end)) end++;
    problem ??= written.nodes[Math.min(start, meant.length - 1)] ?? null;
    const [from, to] = [Math.max(0, start - (reach && reach - 1)), meant.length - end];
    undo.push(text.rewrite(written.nodes.slice(from, reach ? to + reach - 1 : start + 1)));
  }
  for (const one of undo) one();
  return { ...text.write(doc), problem };
}

/**
 * `settle` for a pause in typing, which reads only the blocks that changed since `last` and the ones
 * around them, because a long text takes a moment. A neighbor that still reads as the same block of
 * its own leaves everything after it as it was. In doubt, it reads the whole text.
 */
export function settleNear(ctx: Ctx, text: SourceText, doc: Node, last: Settled | null): Settled {
  if (!last || last.problem) return settle(ctx, text, doc);
  const written = text.write(doc);
  const { nodes, places, markdown } = written;
  const isReference = (node: Node) => node.type.name === 'reference_text';
  let start = 0;
  while (start < nodes.length && nodes[start] === last.nodes[start]) start++;
  let end = nodes.length;
  let oldEnd = last.nodes.length;
  for (; end > start && oldEnd > start; end--, oldEnd--)
    if (nodes[end - 1] !== last.nodes[oldEnd - 1]) break;
  // A mark far away reads differently if its reference came or went.
  if ([...nodes.slice(start, end), ...last.nodes.slice(start, oldEnd)].some(isReference))
    return settle(ctx, text, doc);
  const [from, to] = [Math.max(0, start - 1), Math.min(nodes.length, end + 1)];
  // With the spaces around them, because those can hold link definitions.
  const part = markdown.slice(places[from - 1]?.to ?? 0, places[to]?.from ?? markdown.length);
  const read = shapesOf(parseDocument(ctx, part));
  const meant = nodes.slice(from, to).map(shapeOf);
  const isSame = read.length === meant.length && read.every((shape, i) => shape === meant[i]);
  return isSame ? { ...written, problem: null } : settle(ctx, text, doc);
}

export const parseDocument = (ctx: Ctx, markdown: string): Node => ctx.get(parserCtx)(markdown);
