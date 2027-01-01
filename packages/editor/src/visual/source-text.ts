/**
 * Writes the text of the visual editor back as Markdown, so that only the blocks that someone
 * changed are written anew (decision 0037). Every other block keeps its Markdown, and so does the
 * space between two blocks that are still next to each other.
 *
 * A block is a child of the document: a paragraph, a list or a table.
 */
import type { Node } from '@milkdown/prose/model';

/** Where a block is in the Markdown. */
export interface Place {
  from: number;
  to: number;
}

/** A Markdown text, and the blocks that the editor made of it. */
export interface Loaded {
  source: string;
  nodes: readonly Node[];
  places: readonly Place[];
}

export interface Written {
  markdown: string;
  /** The blocks that have Markdown, and where it is. An empty paragraph has none. */
  nodes: readonly Node[];
  places: readonly Place[];
}

/** Writes blocks that stand next to each other. A block without Markdown gives an empty string. */
export type WriteBlocks = (nodes: readonly Node[]) => string[];

interface Piece {
  node: Node;
  text: string;
  /** Its place among the blocks of the loaded text, if it's one of them. */
  old: number | null;
}

/**
 * An empty paragraph shows a line to type in, and Markdown has nothing for it. One with only spaces
 * and line breaks is the same to readers.
 */
export const isEmptyParagraph = (node: Node) =>
  node.type.name === 'paragraph' &&
  node.children.every((child) =>
    child.isText ? !/[^\s]|\u00A0/.test(child.text ?? '') : child.type.name === 'hardbreak',
  );

const childrenOf = (doc: Node): Node[] => doc.children.filter((node) => !isEmptyParagraph(node));

export class SourceText {
  /** The texts that the document came from, the newest last. An undo can go back to any of them. */
  private loads: Loaded[] = [];
  /** The Markdown of each block as it was loaded, also from an earlier text. */
  private sources = new WeakMap<Node, string>();
  /** Blocks that are written anew, because their Markdown reads differently where they are now. */
  private rewritten = new WeakSet<Node>();

  constructor(private readonly writeBlocks: WriteBlocks) {}

  /** The document has this text now. */
  load(loaded: Loaded): void {
    this.loads = [...this.loads.slice(-49), loaded];
    loaded.nodes.forEach((node, i) => {
      const place = loaded.places[i];
      if (place) this.sources.set(node, loaded.source.slice(place.from, place.to));
    });
  }

  /** Forgets every text, before one that no undo may lead away from. */
  clear(): void {
    this.loads = [];
  }

  /** Writes these blocks anew from now on, with a blank line around each. Returns how to stop that. */
  rewrite(nodes: readonly Node[]): () => void {
    const added = nodes.filter((node) => !this.rewritten.has(node));
    for (const node of added) this.rewritten.add(node);
    return () => {
      for (const node of added) this.rewritten.delete(node);
    };
  }

  write(doc: Node): Written {
    const nodes = childrenOf(doc);
    // After an undo, the document can be an earlier one. Its text then comes back as it was.
    const same = this.loads.findLastIndex(
      (one) =>
        one.nodes.length === nodes.length &&
        one.nodes.every((node, i) => this.fits(node, nodes[i])),
    );
    if (same >= 0) this.loads.push(...this.loads.splice(same, 1));
    const base = this.loads.at(-1) ?? { source: '', nodes: [], places: [] };
    return this.join(base, this.pieces(base, nodes));
  }

  private fits(old: Node, now: Node | undefined): boolean {
    return now !== undefined && !this.rewritten.has(now) && (old === now || old.eq(now));
  }

  /** Finds the Markdown of each block, and writes the ones that have none. */
  private pieces(base: Loaded, nodes: readonly Node[]): Piece[] {
    const matches = this.match(base.nodes, nodes);
    const pieces: Piece[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i] as Node;
      const old = matches[i] ?? null;
      const place = old === null ? undefined : base.places[old];
      const known = place
        ? base.source.slice(place.from, place.to)
        : this.rewritten.has(node)
          ? undefined
          : this.sources.get(node);
      if (known !== undefined) {
        pieces.push({ node, text: known, old });
        continue;
      }
      // Blocks next to each other are written together, because two lists in a row need different
      // signs.
      let end = i + 1;
      const isNew = (at: number) => {
        const one = nodes[at];
        return (
          one !== undefined &&
          (matches[at] ?? null) === null &&
          (this.rewritten.has(one) || !this.sources.has(one))
        );
      };
      while (isNew(end)) end++;
      const run = nodes.slice(i, end);
      this.writeBlocks(run).forEach((text, j) => {
        const one = run[j];
        if (one && text) pieces.push({ node: one, text: withEnding(text, base.source), old: null });
      });
      i = end - 1;
    }
    return pieces;
  }

  /** For each block, which loaded block it is. The matches keep the order of the text. */
  private match(old: readonly Node[], now: readonly Node[]): (number | null)[] {
    const where = new Map(old.map((node, i) => [node, i]));
    const matches: (number | null)[] = now.map(() => null);
    let last = -1;
    now.forEach((node, i) => {
      const at = this.rewritten.has(node) ? undefined : where.get(node);
      if (at === undefined || at <= last) return;
      matches[i] = at;
      last = at;
    });
    // An undo of typing makes a new block with the old words.
    last = -1;
    now.forEach((node, i) => {
      const own = matches[i] ?? null;
      if (own !== null) {
        last = own;
        return;
      }
      const next = matches.slice(i + 1).find((at) => at !== null) ?? old.length;
      for (let at = last + 1; at < next; at++) {
        if (!this.fits(old[at] as Node, node)) continue;
        matches[i] = at;
        last = at;
        return;
      }
    });
    return matches;
  }

  /** Puts the blocks together, with the space that was between them where it still fits. */
  private join({ source, nodes, places }: Loaded, pieces: readonly Piece[]): Written {
    if (!pieces.length && !places.length) return { markdown: source, nodes: [], places: [] };
    const ending = endingOf(source);
    const count = places.length;
    /** What stands between two loaded blocks. Before the first one, it's the start of the text. */
    const space = (after: number) =>
      source.slice(places[after]?.to ?? 0, places[after + 1]?.from ?? source.length);

    let markdown = '';
    const written: Place[] = [];
    const add = (piece: Piece | undefined) => {
      if (!piece) return;
      const from = markdown.length;
      markdown += piece.text;
      written.push({ from, to: markdown.length });
    };
    let at = 0;
    // From one block that is still there to the next one, with what came or went between them.
    for (let left = -1; left < count;) {
      let end = at;
      while (end < pieces.length && pieces[end]?.old === null) end++;
      const right = pieces[end]?.old ?? count;
      const fresh = pieces.slice(at, end);
      const gaps: string[] = [];
      for (let i = left; i < right; i++) gaps.push(space(i));
      const isSame = (piece: Piece | undefined, old: number) =>
        !piece || (!this.rewritten.has(piece.node) && piece.node.type === nodes[old]?.type);
      /** Words right below a link definition could become its title. */
      const isTitle = (piece: Piece | undefined, gap: string) =>
        gap.trim() !== '' && piece?.node.type.name === 'paragraph';
      const spaces = spacesFor(gaps, fresh.length + 1, {
        isStart: left < 0,
        isEnd: right >= count,
        blank: ending + ending,
        keeps: (i) =>
          isSame(fresh[i - 1], left + i) &&
          isSame(fresh[i], left + 1 + i) &&
          !isTitle(fresh[i], gaps[i] ?? ''),
      });
      spaces.forEach((gap, i) => {
        markdown += gap;
        // Only link definitions can stand before the first block.
        if (!places.length && !i)
          markdown = markdown.trim() && markdown.trimEnd() + ending + ending;
        add(fresh[i]);
      });
      add(pieces[end]);
      left = right;
      at = end + 1;
    }
    if (!markdown.trim()) markdown = '';
    // Code without an end goes up to the end of the text, with the last line break.
    else if (places.length && source.endsWith('\n') && !markdown.endsWith('\n')) markdown += ending;
    return { markdown, nodes: pieces.map(({ node }) => node), places: written };
  }
}

/**
 * The spaces around blocks that came, from the ones around the blocks that went. A space can hold
 * link definitions, which something else may need, so each of those stays once, and in its order.
 */
function spacesFor(
  gaps: readonly string[],
  count: number,
  {
    isStart,
    isEnd,
    blank,
    keeps,
  }: {
    isStart: boolean;
    isEnd: boolean;
    blank: string;
    /** True if the blocks around a space are of the same kind as before. */
    keeps: (index: number) => boolean;
  },
): string[] {
  const isOutside = (index: number) => ({
    isFirst: isStart && index === 0,
    isLast: isEnd && index === count - 1,
  });
  /** Two blocks can only be told apart by a blank line, and so can a definition and a block. */
  const apart = (gap: string, index: number) => {
    const { isFirst, isLast } = isOutside(index);
    const words = gap.trim();
    if (!words) return isFirst || isLast || hasBlankLine(gap) ? gap : blank;
    const at = gap.indexOf(words);
    const [before, after] = [gap.slice(0, at), gap.slice(at + words.length)];
    return (
      (isFirst || hasBlankLine(before) ? before : blank) +
      words +
      (isLast || hasBlankLine(after) ? after : blank)
    );
  };
  if (count === gaps.length) return gaps.map((gap, i) => (keeps(i) ? gap : apart(gap, i)));

  /** One space for what was in several. */
  const merge = (some: readonly string[], index: number) => {
    const [first = '', last = ''] = [some[0], some.at(-1)];
    const lines = some.map((gap) => gap.trim()).filter(Boolean);
    if (lines.length) {
      const before = first.slice(0, first.length - first.trimStart().length);
      const after = last.slice(last.trimEnd().length);
      return apart(before + lines.join(blank) + after, index);
    }
    const { isFirst, isLast } = isOutside(index);
    if (isFirst && isLast) return '';
    return apart(isFirst || (!isLast && first.length > last.length) ? first : last, index);
  };
  if (count === 1) return [merge(gaps, 0)];
  const spaces = Array.from({ length: count }, () => blank);
  const isOnlyOne = gaps.length === 1;
  const [head, rest] = isOnlyOne && !isStart ? [[], gaps] : [gaps.slice(0, 1), gaps.slice(1)];
  if (head.length) spaces[0] = merge(head, 0);
  if (rest.length) spaces[count - 1] = merge(rest, count - 1);
  else if (isEnd) spaces[count - 1] = '';
  return spaces;
}

const hasBlankLine = (gap: string) => /\n[ \t]*\r?\n/.test(gap);

/** A text area only has `\n`. A text from anywhere else keeps its own line breaks. */
const endingOf = (source: string) => (source.includes('\r\n') ? '\r\n' : '\n');

const withEnding = (text: string, source: string) =>
  endingOf(source) === '\n' ? text : text.replace(/\r?\n/g, '\r\n');
