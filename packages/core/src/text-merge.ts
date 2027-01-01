import { diffLines, splitLines } from './diff.js';
import type { FootnoteMark } from './footnote-marks.js';
import { possibleLabels } from './footnote-marks.js';
import { footnotesIn } from './footnotes.js';
import { fnv1a } from './hash.js';
import { normalizeNewlines } from './page-form.js';

/**
 * Puts the changes of two people into one text (decision 0035). Both started from the same text.
 * Pure and deterministic.
 *
 * A change that only one side made is taken. Changes of both sides that touch each other are a
 * conflict, which a person has to decide: at least one line that nobody changed has to be between
 * two changes. Nothing that either side wrote is ever left out without a word.
 */

/** A part of the text where both sides changed something. */
export interface TextConflict extends Versions {
  /** The same for the same three texts, so an answer fits only the question that was asked. */
  id: string;
  /** The changes of both sides, theirs first, or null if that makes no sense here. */
  both: readonly string[] | null;
  /** The last heading above it, if there is one. */
  section: string | null;
  /**
   * True if only one side changed these lines. They define a reference that the new text of the
   * other side uses, so it may no longer say what the other side meant.
   */
  isReference: boolean;
}

/** What each version has in one stretch of the text. */
export interface Versions {
  before: readonly string[];
  theirs: readonly string[];
  mine: readonly string[];
}

/** One after the other, the parts give each of the three texts, and each line is in one part. */
export type TextPart =
  | (Versions & { lines: readonly string[]; conflict?: undefined })
  | { conflict: TextConflict; lines?: undefined };

/** A reference that got another name, because both sides used the name for something else. */
export interface RenamedReference {
  from: string;
  to: string;
}

export interface TextMerge {
  parts: readonly TextPart[];
  /** True if the text ends with a line break. */
  endsWithNewline: boolean;
  /** References of my side. Their text was public already, so it keeps its names. */
  renamed: readonly RenamedReference[];
}

/** What to take for a conflict. */
export type MergeChoice = 'theirs' | 'mine' | 'both';

export function mergeText(baseText: string, theirsText: string, mineText: string): TextMerge {
  const [base, theirs, mine] = [baseText, theirsText, mineText].map(normalizeNewlines) as [
    string,
    string,
    string,
  ];
  const unasked = (text: string): TextMerge => ({
    parts: [{ ...versions(base, theirs, mine), lines: splitLines(text) }],
    endsWithNewline: text.endsWith('\n'),
    renamed: [],
  });
  if (mine === base || mine === theirs) return unasked(theirs);
  if (theirs === base) return unasked(mine);

  const end = {
    endsWithNewline: (mine.endsWith('\n') === base.endsWith('\n') ? theirs : mine).endsWith('\n'),
  };
  const plain = stretchesOf(base, theirs, mine);
  if (!canTouchReferences(plain)) return { ...end, parts: withIds(plain), renamed: [] };

  const read = referenceReader();
  const references = separateReferences(read, base, theirs, mine);
  const stretches = stretchesOf(base, theirs, references.mine);
  askAboutReferences(read, stretches);
  const merge = { ...end, parts: withIds(stretches), renamed: references.renamed };
  const conflicts = conflictsOf(merge);
  const doubts = (choice: MergeChoice) =>
    doubtsIn(
      read,
      merge.parts,
      Object.fromEntries(conflicts.map((c) => [c.id, c[choice] ? choice : 'mine'])),
    );
  // A last check, because Markdown has more ways to define a reference than the rules know.
  const isClear = conflicts.length
    ? !doubts('theirs').isUnasked && !doubts('mine').isUnasked
    : isEmpty(doubts('mine'));
  if (!isClear)
    return {
      ...end,
      parts: withIds([{ ...versions(base, theirs, mine), ...UNDECIDED }]),
      renamed: [],
    };
  // Both versions of two parts can name one source twice.
  if (conflicts.some((c) => c.both) && !isEmpty(doubts('both')))
    return { ...merge, parts: withIds(stretches.map((one) => ({ ...one, both: null }))) };
  return merge;
}

const versions = (base: string, theirs: string, mine: string): Versions => ({
  before: splitLines(base),
  theirs: splitLines(theirs),
  mine: splitLines(mine),
});

/** The text with the choices applied, or null if a conflict has no choice that fits it. */
export function textOf(
  { parts, endsWithNewline }: Pick<TextMerge, 'parts' | 'endsWithNewline'>,
  choices: Readonly<Record<string, MergeChoice>>,
): string | null {
  const lines: string[] = [];
  for (const { lines: known, conflict } of parts) {
    const choice = conflict && choices[conflict.id];
    const chosen = known ?? (choice && conflict[choice]);
    if (!chosen) return null;
    lines.push(...chosen);
  }
  return lines.length ? lines.join('\n') + (endsWithNewline ? '\n' : '') : '';
}

export const conflictsOf = ({ parts }: Pick<TextMerge, 'parts'>): TextConflict[] =>
  parts.flatMap(({ conflict }) => (conflict ? [conflict] : []));

type Side = 0 | 1;

/** One change of one side: it replaces the lines from `start` to before `end` of the base. */
interface Change {
  start: number;
  end: number;
  lines: string[];
  /** Where `lines` start in the text of the side. */
  at: number;
  /**
   * The lines that the change touches. An added or removed block can often sit in more than one
   * place with the same result, for example before or after an empty line, and this covers all of
   * them. Otherwise it would depend on the diff whether two changes touch.
   */
  from: number;
  to: number;
}

function changesIn(base: string, text: string): Change[] {
  const before = splitLines(base);
  const after = splitLines(text);
  const changes: Change[] = [];
  let open: Change | null = null;
  let [line, at] = [0, 0];
  for (const { kind, text: words } of diffLines(base, text)) {
    if (kind === 'same') {
      open = null;
      line++;
      at++;
      continue;
    }
    if (!open) changes.push((open = { start: line, end: line, lines: [], at, from: 0, to: 0 }));
    if (kind === 'removed') open.end = ++line;
    else {
      open.lines.push(words);
      at++;
    }
  }
  changes.forEach((change, i) => {
    const { start, end, lines } = change;
    // A block moves only over lines that this side left alone. They are the same in both texts.
    const free: Room = [
      start - (changes[i - 1]?.end ?? 0),
      (changes[i + 1]?.start ?? before.length) - end,
    ];
    const [up, down] =
      start === end
        ? room(after, change.at, change.at + lines.length, free)
        : lines.length === 0
          ? room(before, start, end, free)
          : [0, 0];
    change.from = start - up;
    change.to = end + down;
  });
  return changes;
}

type Room = readonly [up: number, down: number];

/** How far the block from `start` to before `end` can move with the same result, at most `free`. */
function room(lines: readonly string[], start: number, end: number, free: Room): Room {
  let up = 0;
  while (up < free[0] && lines[start - up - 1] === lines[end - up - 1]) up++;
  let down = 0;
  while (down < free[1] && lines[start + down] === lines[end + down]) down++;
  return [up, down];
}

type OwnedChange = Change & { side: Side };

/** A part before it has its id and its section. Without `lines`, somebody has to decide. */
interface Stretch extends Versions {
  lines: readonly string[] | null;
  both: readonly string[] | null;
  isReference: boolean;
}

const UNDECIDED = { lines: null, both: null, isReference: false };

function stretchesOf(baseText: string, theirsText: string, mineText: string): Stretch[] {
  const base = splitLines(baseText);
  const changes = [theirsText, mineText]
    .flatMap((text, side) =>
      changesIn(baseText, text).map((change): OwnedChange => ({ ...change, side: side as Side })),
    )
    .sort((a, b) => a.from - b.from || a.to - b.to);

  // Changes that touch belong together, also by way of a third one.
  const groups: { from: number; to: number; changes: OwnedChange[] }[] = [];
  for (const change of changes) {
    const last = groups.at(-1);
    if (last && change.from <= last.to) {
      last.changes.push(change);
      last.to = Math.max(last.to, change.to);
    } else groups.push({ from: change.from, to: change.to, changes: [change] });
  }

  const stretches: Stretch[] = [];
  const addUnchanged = (lines: string[]) => {
    if (lines.length)
      stretches.push({ ...UNDECIDED, before: lines, theirs: lines, mine: lines, lines });
  };
  let line = 0;
  for (const { from, to, changes } of groups) {
    addUnchanged(base.slice(line, from));
    line = to;
    const [theirs, mine] = ([0, 1] as const).map((side) =>
      applied(
        base,
        from,
        to,
        changes.filter((change) => change.side === side),
      ),
    ) as [string[], string[]];
    const isShared = changes.some((c) => c.side !== changes[0]?.side);
    const stretch = { ...UNDECIDED, before: base.slice(from, to), theirs, mine };
    if (!isShared) stretches.push({ ...stretch, lines: changes[0]?.side === 0 ? theirs : mine });
    else if (isSame(theirs, mine)) stretches.push({ ...stretch, lines: theirs });
    else stretches.push({ ...stretch, both: bothOf(base, from, to, changes, [theirs, mine]) });
  }
  addUnchanged(base.slice(line));
  return stretches;
}

/** The lines from `from` to before `to` of the base, with the changes of one side in them. */
function applied(
  base: readonly string[],
  from: number,
  to: number,
  changes: readonly Change[],
): string[] {
  const lines: string[] = [];
  let line = from;
  for (const change of [...changes].sort((a, b) => a.start - b.start)) {
    lines.push(...base.slice(line, change.start), ...change.lines);
    line = change.end;
  }
  return [...lines, ...base.slice(line, to)];
}

/**
 * The lines with the changes of both sides. Where both replaced the same line, both new versions
 * follow each other. Null if that is the same as one side, or if it defines a reference twice,
 * because readers see only the first definition.
 */
function bothOf(
  base: readonly string[],
  from: number,
  to: number,
  changes: readonly OwnedChange[],
  sides: readonly [string[], string[]],
): string[] | null {
  const sorted = [...changes].sort((a, b) => a.start - b.start || a.end - b.end || a.side - b.side);
  const groups: OwnedChange[][] = [];
  let end = -1;
  for (const change of sorted) {
    if (change.start < end) groups.at(-1)?.push(change);
    else groups.push([change]);
    end = Math.max(end, change.end);
  }
  const lines: string[] = [];
  let line = from;
  let last: OwnedChange | null = null;
  for (const group of groups) {
    const start = Math.min(...group.map((c) => c.start));
    const stop = Math.max(...group.map((c) => c.end));
    const versions = ([0, 1] as const)
      .map((side) => group.filter((c) => c.side === side))
      .filter((own) => own.length > 0)
      .map((own) => applied(base, start, stop, own));
    lines.push(...base.slice(line, start));
    const [first = [], second = []] = versions;
    const isNext = last !== null && last.end === start && last.start === start && stop === start;
    // A table right below the changed lines of the other side would become a part of theirs.
    const isBelow = last?.end === start && startsTable(first);
    if (isNext || isBelow) append(lines, first);
    else lines.push(...first);
    if (!isSame(first, second)) append(lines, second);
    line = stop;
    last = group.at(-1) ?? null;
  }
  lines.push(...base.slice(line, to));
  const defined = lines.flatMap((text) => /^ {0,3}\[\^([^\]\s]+)\]:/.exec(text)?.[1] ?? []);
  const isTwice = new Set(defined.map((label) => label.toLowerCase())).size < defined.length;
  return isTwice || sides.some((side) => isSame(side, lines)) ? null : lines;
}

/** Adds `more` as text of its own, and not as the end of the last paragraph. */
function append(lines: string[], more: readonly string[]): void {
  const last = lines.at(-1);
  const isApart = !last?.trim() || !more[0]?.trim() || goesOn(last, more);
  lines.push(...(isApart ? [] : ['']), ...more);
}

/**
 * True if `more` goes on with what the line `last` is a part of: a list with the same bullets, a table
 * with as many cells, or a list of sources. An empty line would end those. It has to be between two
 * tables and two quotes, because otherwise they become one, and a table loses the cells for which
 * the first one has no column.
 */
function goesOn(last: string, more: readonly string[]): boolean {
  const kindOf = (line = '') => {
    const item = /^(\s*)(?:([-*+])|\d+([.)]))\s/.exec(line);
    if (item) return `${item[1]}${item[2] ?? item[3]}`;
    if (/^ {0,3}\[\^[^\]\s]+\]:/.test(line)) return 'source';
    return /^\s*\|/.test(line) ? `row ${line.replace(/\\./g, '').split('|').length}` : null;
  };
  const kind = kindOf(last);
  return kind !== null && kind === kindOf(more[0]) && !startsTable(more);
}

/** True if the second line is the one below the head of a table, as in `| --- | --- |`. */
const startsTable = ([head = '', below = '']: readonly string[]) =>
  head.includes('|') && /^[\s|:-]+$/.test(below) && below.includes('|') && below.includes('-');

const isSame = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((line, i) => line === b[i]);

/** Gives each conflict its id and its section. */
function withIds(stretches: readonly Stretch[]): TextPart[] {
  const count = new Map<string, number>();
  let section: string | null = null;
  /** The start of a block of code. A line in it that looks like a heading is none. */
  let fence: string | null = null;
  const look = (lines: readonly string[]) => {
    for (const line of lines) {
      const [, mark = '', rest = ''] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
      if (fence !== null) {
        if (mark.startsWith(fence) && !rest.trim()) fence = null;
      } else if (mark) fence = mark;
      else section = /^ {0,3}#{1,6}[ \t]+(.*?)[ \t]*#*[ \t]*$/.exec(line)?.[1] || section;
    }
  };
  return stretches.map(({ lines, both, isReference, ...texts }): TextPart => {
    if (lines) {
      look(lines);
      return { ...texts, lines };
    }
    const { before, theirs, mine } = texts;
    const hash = fnv1a(JSON.stringify([before, theirs, mine]));
    // The same question can come twice in a text.
    const n = (count.get(hash) ?? 0) + 1;
    count.set(hash, n);
    const conflict = { ...texts, both, isReference, id: `${hash}-${n}`, section };
    look(before);
    return { conflict };
  });
}

// References. Two people can both add `[^3]`, for two different sources. Each one is right alone, and
// together one of the two sources is lost, although no line is.

/**
 * False if the changes surely leave every reference as it is. To read the references takes the parser,
 * which is slow, and most changes only fix or add words. This is the case if no text has a
 * reference, or if all lines are simple enough to read without the parser, no source changed and each
 * part has the same references in all three versions.
 */
function canTouchReferences(stretches: readonly Stretch[]): boolean {
  const all = stretches.flatMap(({ before, theirs, mine }) => [before, theirs, mine]);
  if (!all.some((lines) => lines.some((line) => line.includes('[^')))) return false;
  return stretches.some(({ before, theirs, mine, lines }) => {
    const marks = simpleReferences(before);
    if (lines === before) return !marks;
    const others = [simpleReferences(theirs), simpleReferences(mine)];
    return (
      !marks || marks.hasSource || others.some((o) => !o || o.hasSource || o.names !== marks.names)
    );
  });
}

/**
 * The references of some lines, or null if a line has something that only the parser understands: other
 * brackets, code, HTML, a backslash or indented text. A wiki link and a link that end on the same line
 * are fine.
 */
function simpleReferences(lines: readonly string[]): { names: string; hasSource: boolean } | null {
  const names: string[] = [];
  let hasSource = false;
  for (const line of lines) {
    const rest = line.replace(LINK_ON_A_LINE, 'x').replace(SIMPLE_REFERENCE, (name: string) => {
      names.push(name);
      return 'x';
    });
    const isSource = /^ ?\[\^[^[\]]+\]:/.test(line);
    hasSource ||= isSource;
    // Behind the marker of a list or a quote, it can be a source too.
    const isNested = !isSource && /^[^\p{L}]*\[\^[^[\]]+\]:/u.test(line);
    if (isNested || /^ {2}| {4}|\t|[[\]`~<\\]/.test(rest)) return null;
  }
  return { names: names.join(), hasSource };
}

const LINK_ON_A_LINE = /\[\[[^[\]`<\\^]*\]\]|\[[^[\]`<\\^]*\]\([^\s()`<\\]*\)/g;
const SIMPLE_REFERENCE = /\[\^[^[\]`<\\\s]+\](?!\()/g;

/** A place that names a reference, with the numbers of its first and last line, from 0. */
type PlacedMark = FootnoteMark & { first: number; last: number };

/** The references and definitions of a text, for comparing. */
class References {
  readonly references: readonly PlacedMark[];
  readonly definitions: readonly PlacedMark[];
  /** What readers see for each id: the first definition. */
  private readonly shown = new Map<string, PlacedMark>();
  readonly ids: ReadonlySet<string>;
  private readonly byLine = new Map<number, (PlacedMark & { isSource: boolean })[]>();

  constructor(private readonly text: string) {
    const { references, definitions } = footnotesIn(text);
    const breaks = references.length + definitions.length ? [...text.matchAll(/\n/g)] : [];
    const lineOf = (offset: number) => {
      let [low, high] = [0, breaks.length];
      while (low < high) {
        const middle = (low + high) >> 1;
        if ((breaks[middle]?.index ?? 0) < offset) low = middle + 1;
        else high = middle;
      }
      return low;
    };
    const placed = (mark: FootnoteMark): PlacedMark => ({
      ...mark,
      first: lineOf(mark.start),
      last: lineOf(mark.end),
    });
    this.references = references.map(placed);
    this.definitions = definitions.map(placed);
    for (const mark of this.definitions)
      if (!this.shown.has(mark.id)) this.shown.set(mark.id, mark);
    this.ids = new Set(this.marks.map(({ id }) => id));
    for (const [marks, isSource] of [
      [this.references, false],
      [this.definitions, true],
    ] as const)
      for (const mark of marks)
        this.byLine.set(mark.first, [
          ...(this.byLine.get(mark.first) ?? []),
          { ...mark, isSource },
        ]);
  }

  get marks(): PlacedMark[] {
    return [...this.references, ...this.definitions];
  }

  /** What the definition of `id` says, or undefined without one. */
  wordsOf(id: string): string | undefined {
    const mark = this.shown.get(id);
    return mark && this.wordsIn(mark);
  }

  private wordsIn({ start, end, label }: PlacedMark): string {
    return this.text.slice(start + label.length + '[^]:'.length, end).trim();
  }

  /** True if no reader sees one of the definitions of `id`, because an earlier one says something else. */
  hides(id: string): boolean {
    return this.definitions.some(
      (mark) => mark.id === id && this.wordsIn(mark) !== this.wordsOf(id),
    );
  }

  /** The marks whose first line is one of those from `start`. */
  *from(start: number, length: number): Generator<PlacedMark & { isSource: boolean }> {
    for (let line = start; line < start + length; line++) yield* this.byLine.get(line) ?? [];
  }

  /** True if the definition of `id` has one of the lines from `start` to before `end`. */
  isDefinedIn(id: string, start: number, end: number): boolean {
    const mark = this.shown.get(id);
    return mark !== undefined && mark.first < end && mark.last >= start;
  }

  /** The definition that readers see. */
  sourceOf(id: string): PlacedMark | undefined {
    return this.shown.get(id);
  }

  /** The text with other labels, by id. */
  rename(labels: ReadonlyMap<string, string>): string {
    const pieces: string[] = [];
    let done = 0;
    for (const { id, label, start } of this.marks.sort((a, b) => a.start - b.start)) {
      const to = labels.get(id);
      if (to === undefined) continue;
      pieces.push(this.text.slice(done, start + '[^'.length), to);
      done = start + '[^'.length + label.length;
    }
    return pieces.join('') + this.text.slice(done);
  }
}

/** Reads each text once, because that takes a run of the parser. */
function referenceReader(): (text: string) => References {
  const known = new Map<string, References>();
  return (text) => {
    const references = known.get(text) ?? new References(text);
    known.set(text, references);
    return references;
  };
}
type Reader = ReturnType<typeof referenceReader>;

/**
 * Gives my references new names if both sides added the same name for different sources. The name
 * doesn't matter to readers, who see the references counted in the order of the text.
 */
function separateReferences(
  read: Reader,
  baseText: string,
  theirsText: string,
  mineText: string,
): { mine: string; renamed: RenamedReference[] } {
  const [base, theirs, mine] = [read(baseText), read(theirsText), read(mineText)];
  const taken = new Set(
    [baseText, theirsText, mineText].flatMap((text) =>
      [...possibleLabels(text)].map((label) => label.toLowerCase()),
    ),
  );
  const isNumber = (label: string) => /^\d{1,6}$/.test(label);
  const seen = new Set<string>();
  let highest = Math.max(0, ...[...taken].filter(isNumber).map(Number));
  const labels = new Map<string, string>();
  const renamed: RenamedReference[] = [];
  for (const { id, label } of mine.marks) {
    if (seen.has(id) || base.ids.has(id) || !theirs.ids.has(id)) continue;
    seen.add(id);
    // Both mean the same source, or both forgot to name one.
    if (mine.wordsOf(id) === theirs.wordsOf(id)) continue;
    const name = (n: number) => (isNumber(label) ? String(n) : `${label}-${n}`);
    let n = isNumber(label) ? highest + 1 : 2;
    while (taken.has(name(n).toLowerCase())) n++;
    if (isNumber(label)) highest = n;
    const to = name(n);
    taken.add(to.toLowerCase());
    labels.set(id, to);
    renamed.push({ from: label, to });
  }
  return { mine: labels.size ? mine.rename(labels) : mineText, renamed };
}

const SIDES = ['theirs', 'mine'] as const;
type SideName = (typeof SIDES)[number];
const otherThan = (side: SideName): SideName => (side === 'mine' ? 'theirs' : 'mine');

/** The parts of a text with the numbers of their first lines in each version. */
function placed<T extends Versions>(
  parts: readonly T[],
): { part: T; at: Record<keyof Versions, number> }[] {
  const next = { before: 0, theirs: 0, mine: 0 };
  return parts.map((part) => {
    const at = { ...next };
    for (const version of ['before', 'theirs', 'mine'] as const)
      next[version] += part[version].length;
    return { part, at };
  });
}

const textIn = (parts: readonly Versions[], version: keyof Versions) =>
  parts.flatMap((part) => part[version]).join('\n');

/** The references that the new text of each side uses, and that it didn't use before in the same place. */
function usedAnew(read: Reader, parts: readonly Versions[]): Record<SideName, Set<string>> {
  const base = read(textIn(parts, 'before'));
  const used = { theirs: new Set<string>(), mine: new Set<string>() };
  for (const side of SIDES) {
    const own = read(textIn(parts, side));
    for (const { part, at } of placed(parts)) {
      if (isSame(part[side], part.before)) continue;
      const count = new Map<string, number>();
      for (const { id, isSource } of own.from(at[side], part[side].length))
        if (!isSource) count.set(id, (count.get(id) ?? 0) + 1);
      for (const { id, isSource } of base.from(at.before, part.before.length))
        if (!isSource) count.set(id, (count.get(id) ?? 0) - 1);
      for (const [id, n] of count) if (n > 0) used[side].add(id);
    }
  }
  return used;
}

/**
 * Makes a question of a change to the definition of a reference that new text of the other side uses.
 * The other person read the old definition.
 */
function askAboutReferences(read: Reader, stretches: Stretch[]): void {
  const base = read(textIn(stretches, 'before'));
  const used = usedAnew(read, stretches);
  for (const side of SIDES) {
    const own = read(textIn(stretches, side));
    const changed = [...used[otherThan(side)]].filter((id) => {
      const words = base.wordsOf(id);
      return words !== undefined && words !== own.wordsOf(id);
    });
    if (!changed.length) continue;
    for (const { part, at } of placed(stretches)) {
      if (!part.lines || isSame(part[side], part.before) || isSame(part.theirs, part.mine))
        continue;
      const isHere = (references: References, version: keyof Versions) =>
        changed.some((id) =>
          references.isDefinedIn(id, at[version], at[version] + part[version].length),
        );
      if (isHere(base, 'before') || isHere(own, side)) {
        part.lines = null;
        part.isReference = true;
      }
    }
  }
}

/** References that need a look, by their names in the text. */
export interface ReferenceDoubts {
  /** They have no source, because a choice left it out. */
  lost: string[];
  /**
   * They can lead to another source than the one that their author meant, or one of two sources for
   * them doesn't show.
   */
  unclear: string[];
}

const isEmpty = ({ lost, unclear }: ReferenceDoubts) => !lost.length && !unclear.length;

/** What became of the references in the text with these choices. Every conflict needs one. */
export const referenceDoubts = (
  { parts }: Pick<TextMerge, 'parts'>,
  choices: Readonly<Record<string, MergeChoice>>,
): ReferenceDoubts => {
  const { lost, unclear } = doubtsIn(referenceReader(), parts, choices);
  return { lost, unclear };
};

/**
 * Compares each reference in the merged text with the version that its line came from. It has to be a
 * reference there too, and lead to the same words. That finds what no rule for a single case
 * does: a link that became a reference because the other text defines its name, and a source that is
 * now in a block of code.
 *
 * `isUnasked` says if one of the unclear references is unclear for another reason than a choice of its
 * source.
 */
function doubtsIn(
  read: Reader,
  parts: readonly TextPart[],
  choices: Readonly<Record<string, MergeChoice>>,
): ReferenceDoubts & { isUnasked: boolean } {
  const all = parts.map((part) => part.conflict ?? part);
  const own = { theirs: read(textIn(all, 'theirs')), mine: read(textIn(all, 'mine')) };
  const text = textOf({ parts, endsWithNewline: false }, choices) ?? '';
  const merged = read(text);
  if (!merged.ids.size && !own.theirs.ids.size && !own.mine.ids.size)
    return { lost: [], unclear: [], isUnasked: false };
  const used = usedAnew(read, all);

  const lost = new Map<string, string>();
  const unclear = new Map<string, string>();
  let isUnasked = false;
  const doubt = (id: string, label: string, isAnswered = false) => {
    unclear.set(id, label);
    isUnasked ||= !isAnswered;
  };
  /** The lines of each side that are in the merged text, and the merged lines that someone chose. */
  const kept = { theirs: new Set<number>(), mine: new Set<number>() };
  const chosen = new Set<number>();
  const pieces = placed(all).map(({ part, at }, i) => {
    const { lines: known, conflict } = parts[i] ?? {};
    const choice = conflict && choices[conflict.id];
    const lines = known ?? (choice && conflict[choice]) ?? [];
    const sides = SIDES.filter((side) =>
      choice ? choice === 'both' || choice === side : isSame(lines, part[side]),
    );
    return { part, at, lines, sides, choice };
  });
  let line = 0;
  for (const { part, at, lines, sides, choice } of pieces) {
    for (const side of sides)
      for (let i = 0; i < part[side].length; i++) kept[side].add(at[side] + i);
    if (choice) for (let i = 0; i < lines.length; i++) chosen.add(line + i);
    line += lines.length;
  }

  const isMeant = (id: string, side: SideName): boolean => {
    const [words, meant] = [merged.wordsOf(id), own[side].wordsOf(id)];
    if (meant === undefined || meant === words) return true;
    // The other side changed the source, and both sides use the name only where it was before.
    const other = otherThan(side);
    const isKnown = !used[side].has(id) && !used[other].has(id);
    return words !== undefined && isKnown && own[other].wordsOf(id) === words;
  };
  line = 0;
  for (const { part, at, lines, sides, choice } of pieces) {
    const keyOf = ({ id, isSource }: { id: string; isSource: boolean }) =>
      `${isSource ? ':' : ''}${id}`;
    const here = new Map([...merged.from(line, lines.length)].map((mark) => [keyOf(mark), mark]));
    line += lines.length;
    const there = sides.map(
      (side) =>
        new Map(
          [...own[side].from(at[side], part[side].length)].map((mark) => [keyOf(mark), mark]),
        ),
    );
    for (const [key, { id, label }] of [...there, here].flatMap((marks) => [...marks])) {
      const isHere = here.has(key);
      // Of both versions, one can have removed a line of the other.
      if (choice === 'both' && !isHere) continue;
      if (!there.some((marks) => marks.has(key) === isHere)) doubt(id, label);
    }
    for (const { id, label, isSource } of here.values()) {
      const by = sides.filter((_, i) => there[i]?.has(id));
      if (isSource || !by.length || by.some((side) => isMeant(id, side))) continue;
      const source = merged.sourceOf(id);
      if (source) {
        doubt(id, label, chosen.has(source.first));
      } else {
        const isThere = by.some((side) => kept[side].has(own[side].sourceOf(id)?.first ?? -1));
        if (isThere) doubt(id, label);
        else lost.set(id, label);
      }
    }
  }
  for (const { id, label } of merged.definitions)
    if (merged.hides(id) && !SIDES.some((side) => own[side].hides(id))) doubt(id, label);
  return {
    lost: [...lost.values()],
    unclear: [...unclear].filter(([id]) => !lost.has(id)).map(([, label]) => label),
    isUnasked,
  };
}
