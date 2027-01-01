/**
 * Places in the Markdown and in the visual text. Both ways are only for the cursor and for showing
 * something, so the nearest place is good enough. No change of the text depends on them.
 */
import type { Node } from '@milkdown/prose/model';
import type { WriteBlocks, Written } from './source-text.js';
import { isEmptyParagraph } from './source-text.js';

/** A sign that no text has. */
const PROBE = '\uE000';

const isWordSign = (sign: string) => /[\p{L}\p{N}]/u.test(sign);

/** Where a block starts in the document. */
function startOf(doc: Node, block: Node | undefined): number | null {
  let found: number | null = null;
  doc.forEach((node, offset) => {
    if (node === block) found ??= offset;
  });
  return found;
}

/** The place in the document for one in the Markdown. Null if nothing shows there. */
export function positionAt(
  doc: Node,
  { markdown, nodes, places }: Written,
  offset: number,
  parse: (markdown: string) => Node,
): number | null {
  const index = places.findIndex(({ to }) => offset <= to);
  const block = nodes[index < 0 ? nodes.length - 1 : index];
  const start = startOf(doc, block);
  if (start === null || !block || block.type.name === 'reference_text') return null;
  const place = places[nodes.indexOf(block)];
  if (!place) return start + 1;
  const source = markdown.slice(place.from, place.to);
  const at = Math.max(0, offset - place.from);
  let found: number | null = null;
  parse(source.slice(0, at) + PROBE + source.slice(at)).firstChild?.descendants((inner, pos) => {
    const sign = inner.isText ? (inner.text?.indexOf(PROBE) ?? -1) : -1;
    if (sign >= 0) found ??= pos + sign + 1;
  });
  // Next to a sign of Markdown, the probe can make another block of this one.
  if (found === null) return start + 1;
  return Math.min(start + found, start + block.nodeSize - 1);
}

/** The place in the Markdown for one in the document. */
export function offsetAt(
  doc: Node,
  { markdown, nodes, places }: Written,
  position: number,
  write: WriteBlocks,
): number {
  const $at = doc.resolve(position);
  const index = $at.index(0);
  const block = doc.maybeChild(index);
  if (!block || isEmptyParagraph(block)) {
    // Right after the block above the empty line.
    const above = doc.children.slice(0, index).findLast((node) => nodes.includes(node));
    return above ? (places[nodes.indexOf(above)]?.to ?? 0) : 0;
  }
  const place = places[nodes.indexOf(block)];
  if (!place) return markdown.length;
  if (!$at.parent.isTextblock) return place.to;
  const inside = position - $at.start(1);
  // With the marks around it, or it would split a link in two.
  const probe = doc.type.schema.text(PROBE, $at.marks());
  const { parent, parentOffset } = $at;
  const textblock = parent.copy(
    parent.content.cut(0, parentOffset).addToEnd(probe).append(parent.content.cut(parentOffset)),
  );
  const probed = replaceInside(block, parent, textblock, inside);
  const written = probed ? (write([probed])[0] ?? '') : '';
  const sign = written.indexOf(PROBE);
  if (sign < 0) return place.to;
  const before = written.slice(0, sign);
  const words = [...before].filter(isWordSign).length;
  const source = markdown.slice(place.from, place.to);
  let at = 0;
  for (let count = 0; count < words && at < source.length;) {
    const one = String.fromCodePoint(source.codePointAt(at) ?? 0);
    if (isWordSign(one)) count++;
    at += one.length;
  }
  // The signs between the last word and the cursor, such as a period.
  const tail = /[^\p{L}\p{N}]*$/u.exec(before)?.[0] ?? '';
  if (source.startsWith(tail, at)) at += tail.length;
  return place.from + at;
}

/** The block with another textblock in the place of `old`, which holds the position `inside`. */
function replaceInside(block: Node, old: Node, now: Node, inside: number): Node | null {
  if (block === old) return now;
  let offset = 0;
  const children: Node[] = [];
  let isDone = false;
  for (const child of block.children) {
    const isHere = !isDone && inside >= offset && inside <= offset + child.nodeSize;
    const replaced = isHere ? replaceInside(child, old, now, inside - offset - 1) : null;
    if (replaced) isDone = true;
    children.push(replaced ?? child);
    offset += child.nodeSize;
  }
  return isDone ? block.type.create(block.attrs, children) : null;
}
