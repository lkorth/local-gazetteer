/**
 * A line diff for the history, review and conflict views. Pure and deterministic.
 *
 * Edits to a wiki page usually touch a few lines in the middle, so the common start and end
 * are trimmed first and the longest common subsequence runs only on the lines between.
 * If that is too large for a table, lines that are in both texts once split it into smaller parts. A
 * part without such a line is shown as every old line removed and every new line added, which is
 * still correct, only less precise.
 */

export type DiffKind = 'same' | 'added' | 'removed';

export interface DiffLine {
  kind: DiffKind;
  text: string;
}

export interface DiffHunk {
  /** Line number of the hunk's first line in the old text, counted from 1. */
  oldStart: number;
  /** Line number of the hunk's first line in the new text, counted from 1. */
  newStart: number;
  lines: DiffLine[];
}

/**
 * Largest table (changed old lines times changed new lines) the exact diff builds: 4 MB.
 * The review queue builds one diff per pending edit, so this bounds its memory.
 */
const MAX_TABLE_CELLS = 1_000_000;

export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  // A final newline ends the last line. It does not start an empty one.
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Every line of both texts, in order, marked as unchanged, added or removed. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const same = (text: string): DiffLine => ({ kind: 'same', text });
  return [
    ...a.slice(0, start).map(same),
    ...diffMiddle(a.slice(start, endA), b.slice(start, endB)),
    ...a.slice(endA).map(same),
  ];
}

function diffMiddle(a: string[], b: string[]): DiffLine[] {
  const removed = (text: string): DiffLine => ({ kind: 'removed', text });
  const added = (text: string): DiffLine => ({ kind: 'added', text });
  if (a.length === 0 || b.length === 0) return [...a.map(removed), ...b.map(added)];
  if (a.length * b.length > MAX_TABLE_CELLS) {
    const anchors = commonAnchors(a, b);
    if (!anchors.length) return [...a.map(removed), ...b.map(added)];
    // The parts between the anchors are shorter, so each one can have a table of its own.
    let [i, j] = [0, 0];
    const parts = anchors.map(([nextA, nextB]) => {
      const part = diffMiddle(a.slice(i, nextA), b.slice(j, nextB));
      [i, j] = [nextA + 1, nextB + 1];
      return [...part, { kind: 'same' as const, text: a[nextA] as string }];
    });
    return [...parts, diffMiddle(a.slice(i), b.slice(j))].flat();
  }

  // lcs[i * width + j] is the length of the longest common subsequence of a[i..] and b[j..].
  const width = b.length + 1;
  const lcs = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i * width + j] =
        a[i] === b[j]
          ? (lcs[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(lcs[(i + 1) * width + j] ?? 0, lcs[i * width + j + 1] ?? 0);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const lineA = a[i] as string;
    const lineB = b[j] as string;
    if (lineA === lineB) {
      out.push({ kind: 'same', text: lineA });
      i++;
      j++;
    } else if ((lcs[(i + 1) * width + j] ?? 0) >= (lcs[i * width + j + 1] ?? 0)) {
      out.push(removed(lineA));
      i++;
    } else {
      out.push(added(lineB));
      j++;
    }
  }
  return [...out, ...a.slice(i).map(removed), ...b.slice(j).map(added)];
}

/**
 * Lines that are in both texts once each, as pairs of their positions, in the same order in both. They
 * are the longest such list, as in a patience diff.
 */
function commonAnchors(a: readonly string[], b: readonly string[]): [number, number][] {
  const once = (lines: readonly string[]) => {
    const places = new Map<string, number | null>();
    lines.forEach((line, i) => places.set(line, places.has(line) ? null : i));
    return places;
  };
  const [inA, inB] = [once(a), once(b)];
  interface Anchor {
    pair: [number, number];
    previous: Anchor | undefined;
  }
  // The last anchor of the best list of each length. Their positions in `b` go up.
  const ends: Anchor[] = [];
  for (const [line, i] of inA) {
    const j = inB.get(line);
    if (i === null || j === null || j === undefined) continue;
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((ends[middle]?.pair[1] ?? 0) < j) low = middle + 1;
      else high = middle;
    }
    ends[low] = { pair: [i, j], previous: ends[low - 1] };
  }
  const anchors: [number, number][] = [];
  for (let end = ends.at(-1); end; end = end.previous) anchors.push(end.pair);
  return anchors.reverse();
}

/**
 * Groups a diff into hunks: each run of changes with up to `context` unchanged lines
 * around it. Runs closer together than twice the context share one hunk.
 */
export function diffHunks(lines: readonly DiffLine[], context = 3): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let lastChange = -Infinity;
  let oldLine = 1;
  let newLine = 1;
  const positions = lines.map((line) => {
    const position = { oldLine, newLine };
    if (line.kind !== 'added') oldLine++;
    if (line.kind !== 'removed') newLine++;
    return position;
  });

  lines.forEach((line, index) => {
    if (line.kind === 'same') return;
    const from = Math.max(index - context, 0);
    if (current && from <= lastChange + context + 1) {
      for (let k = lastChange + 1; k <= index; k++) current.lines.push(lines[k] as DiffLine);
    } else {
      if (current) closeHunk(current, lines, lastChange, context);
      const position = positions[from] as { oldLine: number; newLine: number };
      current = {
        oldStart: position.oldLine,
        newStart: position.newLine,
        lines: lines.slice(from, index + 1),
      };
      hunks.push(current);
    }
    lastChange = index;
  });
  if (current) closeHunk(current, lines, lastChange, context);
  return hunks;
}

function closeHunk(
  hunk: DiffHunk,
  lines: readonly DiffLine[],
  lastChange: number,
  context: number,
): void {
  hunk.lines.push(...lines.slice(lastChange + 1, lastChange + 1 + context));
}

/** True if the diff has at least one added or removed line. */
export function hasChanges(lines: readonly DiffLine[]): boolean {
  return lines.some((line) => line.kind !== 'same');
}
