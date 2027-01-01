/**
 * References in the Markdown of a page: finds them, and works out the edits that add, change or
 * remove one. A reference is a plain footnote (decision 0036). Everything here reads and writes
 * text only, so it works for any way of writing. Each edit is checked by parsing the result, so a
 * place that the parser reads differently gives no edit in place of a wrong one.
 */
import type { FootnoteDefinition, Nodes, Root } from 'mdast';
import { CONTINUE, SKIP, visit } from 'unist-util-visit';
import type { FootnoteMark } from './footnote-marks.js';
import { footnoteMarks } from './footnote-marks.js';
import { parseMarkdown, rangeOf } from './markdown-tree.js';
import type { Edit } from './text-edits.js';
import { applyEdits } from './text-edits.js';

export interface Range {
  start: number;
  end: number;
}

export interface Reference {
  /** As written. It never changes. */
  label: string;
  /** The Markdown of its first definition without the label, or null if there is none. */
  text: string | null;
  /** The number that readers see, or null if they see none. */
  number: number | null;
  /** Where its marks are in the text. */
  marks: Range[];
  /** Where its definitions are, without the line break after them. Readers see the first one. */
  definitions: Range[];
}

/** What the form asks for. */
export interface ReferenceFields {
  source: string;
  address: string;
  date: string;
  /** True if `source` is the whole reference as Markdown that someone wrote by hand. */
  asWritten?: boolean;
}

/**
 * The web addresses that stand in the words as they are. Readers get everything up to the next
 * space as part of such an address, a mark and the end of bold words too. Addresses in code and
 * in links don't count, and neither does anything past the end of the block, such as the next
 * cell of a table.
 */
function bareAddresses(markdown: string, tree: Root): Range[] {
  const found: Range[] = [];
  visit(tree, (block) => {
    if (block.type !== 'paragraph' && block.type !== 'heading' && block.type !== 'tableCell')
      return CONTINUE;
    const last = block.children.at(-1);
    visit(block, (node) => {
      if (node.type === 'link' || node.type === 'linkReference') return SKIP;
      if (node.type !== 'text' || !last) return CONTINUE;
      const [from, to] = rangeOf(node);
      const words = markdown.slice(from, to);
      for (const { index } of words.matchAll(/(?<![\p{L}\p{N}])(?:https?:\/\/|www\.)/giu)) {
        const start = from + index;
        const url = /^[^\s<]*/.exec(markdown.slice(start, rangeOf(last)[1]))?.[0] ?? '';
        found.push({ start, end: start + url.length });
      }
      return CONTINUE;
    });
    return SKIP;
  });
  return found;
}

/** Every reference of a text: those that readers see by their number, then the others. */
export function listReferences(markdown: string): Reference[] {
  return readReferences(markdown).references;
}

export interface Read {
  tree: Root;
  references: Reference[];
}

export function readReferences(markdown: string, tree = parseMarkdown(markdown)): Read {
  const definitions: FootnoteDefinition[] = [];
  visit(tree, 'footnoteDefinition', (node) => void definitions.push(node));
  const defined = new Set(definitions.map(({ identifier }) => identifier));
  const swallowed = bareAddresses(markdown, tree);
  const marks = footnoteMarks(markdown, tree, defined, parseMarkdown).filter(
    ({ start }) => !swallowed.some((url) => url.start < start && start < url.end),
  );

  const byId = new Map<string, Reference>();
  const at = (identifier: string, label: string) => {
    let one = byId.get(identifier);
    if (!one) {
      one = { label, text: null, number: null, marks: [], definitions: [] };
      byId.set(identifier, one);
    }
    return one;
  };
  for (const { id, label, start, end } of marks) at(id, label).marks.push({ start, end });
  for (const node of definitions) {
    const [from, to] = rangeOf(node);
    // The label as written, because the parser's has the escapes and entities read.
    const label = /^\[\^((?:\\.|[^\]\\])+)\]:/.exec(markdown.slice(from))?.[1];
    const one = at(node.identifier, label ?? node.identifier);
    let start = from;
    while (/[ \t]/.test(markdown[start - 1] ?? '')) start--;
    const end = start + markdown.slice(start, to).trimEnd().length;
    one.definitions.push({ start, end });
    one.text ??= definitionText(markdown.slice(from, end));
  }
  number(definitions, marks, byId);
  const all = [...byId.values()];
  const position = ({ marks: [mark], definitions: [definition] }: Reference) =>
    mark?.start ?? definition?.start ?? 0;
  all.sort((a, b) => {
    if (a.number !== null || b.number !== null)
      return (a.number ?? Infinity) - (b.number ?? Infinity);
    return position(a) - position(b);
  });
  return { tree, references: all };
}

/**
 * Gives the numbers that readers see: in the order of the text, and then those that only other
 * references point to.
 */
function number(
  definitions: readonly FootnoteDefinition[],
  marks: readonly FootnoteMark[],
  byId: ReadonlyMap<string, Reference>,
): void {
  const first = new Map<string, FootnoteDefinition>();
  for (const node of definitions) if (!first.has(node.identifier)) first.set(node.identifier, node);
  const inside = (mark: FootnoteMark, node: FootnoteDefinition) => {
    const [start, end] = rangeOf(node);
    return mark.start >= start && mark.end <= end;
  };
  const order: string[] = [];
  const see = (mark: FootnoteMark) => {
    if (first.has(mark.id) && !order.includes(mark.id)) order.push(mark.id);
  };
  for (const mark of marks) if (!definitions.some((node) => inside(mark, node))) see(mark);
  // The loop also visits what it adds.
  for (const identifier of order) {
    const node = first.get(identifier);
    for (const mark of marks) if (node && inside(mark, node)) see(mark);
  }
  order.forEach((identifier, i) => {
    const one = byId.get(identifier);
    if (one) one.number = i + 1;
  });
}

/** What a definition says: without its label and the indentation of its other lines. */
function definitionText(source: string): string {
  const [first = '', ...rest] = source.split(/\r?\n/);
  const lines = [
    first.replace(/^\s*\[\^(?:\\.|[^\]\\])+\]:[ \t]*/, ''),
    ...rest.map((line) => line.replace(/^(?: {1,4}|\t)/, '')),
  ];
  return lines.join('\n').trim();
}

/** The definition of a reference, as lines of a text with this line break. */
function definitionLines(label: string, text: string, newline: string): string {
  const [first = '', ...rest] = text.trim().split(/\r?\n/);
  return [`[^${label}]: ${first}`, ...rest.map((line) => (line ? `    ${line}` : ''))].join(
    newline,
  );
}

const newlineOf = (markdown: string) => (markdown.includes('\r\n') ? '\r\n' : '\n');

/** The first number that no mark or definition of the text uses as its label. */
function freeLabel(references: readonly Reference[]): string {
  const taken = new Set(references.map(({ label }) => label.toLowerCase()));
  let next = 1;
  while (taken.has(String(next))) next++;
  return String(next);
}

/** The edits that add a mark, and where the mark and the label are in the result. */
export interface Placed {
  edits: Edit[];
  label: string;
  /** Where the mark starts in the new text. */
  at: number;
}

/**
 * Adds a reference: its mark at the caret, and its line at the end of the text. With no caret,
 * the mark goes after the last words. The caret moves to the next place where a mark works, for
 * example out of a link or a block of code. Null if the text has no such place, for example below
 * a block of code without an end.
 */
export function addReference(
  markdown: string,
  caret: number | null,
  fields: ReferenceFields,
): Placed | null {
  const read = readReferences(markdown);
  const label = freeLabel(read.references);
  const newline = newlineOf(markdown);
  const body = fields.asWritten ? fields.source : referenceText(fields);
  const end = markdown.trimEnd().length;
  const last = read.tree.children.at(-1)?.type === 'footnoteDefinition';
  const gap = end === 0 ? '' : last ? newline : newline + newline;
  const line: Edit = {
    start: end,
    end: markdown.length,
    text: gap + definitionLines(label, body, newline) + newline,
  };
  for (const position of places(markdown, read, caret)) {
    const { mark, shift } = markAt(markdown, read.tree, position, label);
    // A mark after the last words joins the line, so the two make one edit.
    const edits: Edit[] =
      position < end
        ? [{ start: position, end: position, text: mark }, line]
        : [{ ...line, text: mark + (end === 0 ? newline + newline : '') + line.text }];
    const at = Math.min(position, end) + shift;
    if (isAdded(read, applyEdits(markdown, edits), label, at, body)) return { edits, label, at };
  }
  return null;
}

/**
 * The mark as it goes in at a place. After a web address it takes a space, or it would be part of
 * the address. Where there's only a definition before it, it takes a paragraph of its own.
 */
function markAt(markdown: string, tree: Root, position: number, label: string) {
  const newline = newlineOf(markdown);
  const joins = bareAddresses(markdown, tree).some(
    (url) => url.start < position && position <= url.end,
  );
  const before = isInDefinition(tree, position) ? newline + newline : joins ? ' ' : '';
  return { mark: `${before}[^${label}]`, shift: before.length };
}

/** Puts another mark of a reference at the caret, moved as `addReference` does. */
export function useReference(markdown: string, caret: number, label: string): Placed | null {
  const read = readReferences(markdown);
  const one = find(read.references, label);
  if (!one) return null;
  for (const position of places(markdown, read, caret)) {
    const { mark, shift } = markAt(markdown, read.tree, position, one.label);
    const edits = [{ start: position, end: position, text: mark }];
    const at = position + shift;
    const result = readReferences(applyEdits(markdown, edits));
    const now = find(result.references, label);
    if (
      now?.marks.length === one.marks.length + 1 &&
      now.marks.some(({ start }) => start === at) &&
      !isInDefinition(result.tree, at) &&
      isSameElsewhere(read, result, label)
    )
      return { edits, label: one.label, at };
  }
  return null;
}

/**
 * Writes the definition of a reference anew. Null if the text can't take it there, also for a
 * definition inside a quote or a list, which its author changes in the text.
 */
export function changeReference(
  markdown: string,
  label: string,
  fields: ReferenceFields,
): Edit[] | null {
  const read = readReferences(markdown);
  const one = find(read.references, label);
  if (!one || isNested(read.tree, label)) return null;
  const newline = newlineOf(markdown);
  const body = fields.asWritten ? fields.source : referenceText(fields);
  const line = definitionLines(one.label, body, newline);
  const [definition] = one.definitions;
  const end = markdown.trimEnd().length;
  const edits = [
    definition
      ? { ...definition, text: line }
      : { start: end, end: markdown.length, text: newline + newline + line + newline },
  ];
  const result = readReferences(applyEdits(markdown, edits));
  const now = find(result.references, label);
  return now?.text === normal(body) &&
    now.marks.length === one.marks.length &&
    isSameElsewhere(read, result, label)
    ? edits
    : null;
}

/** Removes every mark and every definition of a reference. Null if the rest would change. */
export function removeReference(markdown: string, label: string): Edit[] | null {
  const read = readReferences(markdown);
  const one = find(read.references, label);
  if (!one || isNested(read.tree, label)) return null;

  // Definitions with only blank lines between them go as one.
  const blocks: Range[] = [];
  for (const { start, end } of one.definitions) {
    const last = blocks.at(-1);
    if (last && !markdown.slice(last.end, start).trim()) last.end = end;
    else blocks.push({ start, end });
  }
  const cuts = blocks.map((block) => lines(markdown, block));
  for (const mark of one.marks) {
    // A space before the mark would be left before a period or at the end of a line.
    let { start } = mark;
    if (/^(?:[.,;:!?)]|\s|$)/.test(markdown.slice(mark.end, mark.end + 1)))
      while (start > 0 && /[ \t]/.test(markdown[start - 1] ?? '')) start--;
    // At the start of a line, the space after it goes instead.
    let { end } = mark;
    if (start === 0 || markdown[start - 1] === '\n') {
      start = mark.start;
      while (/[ \t]/.test(markdown[end] ?? '')) end++;
    }
    cuts.push({ start, end });
  }
  const edits = merged(cuts).map((cut) => ({ ...cut, text: '' }));
  const result = readReferences(applyEdits(markdown, edits));
  return !find(result.references, label) && isSameElsewhere(read, result, label) ? edits : null;
}

/** Ranges in their order, with those that overlap or touch as one. */
function merged(ranges: readonly Range[]): Range[] {
  const all: Range[] = [];
  for (const { start, end } of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = all.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else all.push({ start, end });
  }
  return all;
}

/**
 * A definition with its line break. The blank lines after it go only if there's one before it too,
 * or the blocks around it would join.
 */
function lines(markdown: string, { start, end }: Range): Range {
  const rest = markdown.slice(end);
  if (!rest.trim()) {
    // The last lines of the text: the blank lines before them go too, and one line break stays.
    const words = markdown.slice(0, start).trimEnd().length;
    return { start: words && markdown.indexOf('\n', words) + 1, end: markdown.length };
  }
  const isApart = start === 0 || /\n[ \t]*\r?\n$/.test(markdown.slice(0, start));
  const gap = isApart ? /^(?:[ \t]*\r?\n)*/ : /^[ \t]*\r?\n/;
  return { start, end: end + (gap.exec(rest)?.[0].length ?? 0) };
}

const find = (references: readonly Reference[], label: string) =>
  references.find((one) => one.label.toLowerCase() === label.toLowerCase());

const normal = (text: string) => definitionText(definitionLines('x', text, '\n'));

const identifierOf = (label: string) => label.toUpperCase().toLowerCase();

/** True if a definition of this label stands inside a quote, a list or another definition. */
function isNested(tree: Root, label: string): boolean {
  let nested = false;
  visit(tree, 'footnoteDefinition', (node, _, parent) => {
    if (node.identifier === identifierOf(label) && parent?.type !== 'root') nested = true;
  });
  return nested;
}

function isInDefinition(tree: Root, at: number): boolean {
  let found = false;
  visit(tree, 'footnoteDefinition', (node) => {
    const [start, end] = rangeOf(node);
    if (start <= at && at <= end) found = true;
  });
  return found;
}

/**
 * True if readers see the same in both texts, apart from the reference with this label. The
 * other references that they saw are still there to see.
 */
function isSameElsewhere(before: Read, after: Read, label: string): boolean {
  const without = identifierOf(label);
  return (
    reading(before.tree, { without }) === reading(after.tree, { without }) &&
    before.references.every(
      (one) =>
        identifierOf(one.label) === without ||
        one.number === null ||
        (find(after.references, one.label)?.number ?? null) !== null,
    )
  );
}

/** What of a node changes what readers see, besides its type and what's inside it. */
const SEEN = [
  'value',
  'url',
  'title',
  'alt',
  'identifier',
  'depth',
  'ordered',
  'start',
  'spread',
  'checked',
  'align',
  'lang',
  'meta',
] as const;

/**
 * What readers see of a text, as one string to compare. `without` leaves out a reference with its
 * definitions, and `drop` leaves out these words where they stand. Spaces count as readers see
 * them, and a paragraph that has nothing left doesn't count.
 */
export function reading(tree: Root, { without = '', drop = '' }): string {
  // Without a definition, a mark is words.
  const words = without.replace(/\\(?=[!-/:-@[-`{-~])/g, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mark = without ? new RegExp(`\\[\\^${words}\\]`, 'giu') : null;
  const clean = (text: string) => {
    let out = mark ? text.replace(mark, '') : text;
    if (drop) out = out.replace(drop, '');
    return out.replace(/\s+/g, ' ').replace(/ (?=[.,;:!?)])/g, '');
  };
  const read = (node: Nodes): string => {
    if (
      (node.type === 'footnoteReference' || node.type === 'footnoteDefinition') &&
      node.identifier === without
    )
      return '';
    const seen = SEEN.map((key) => {
      const value = (node as unknown as Record<string, unknown>)[key];
      return value == null ? '' : `${key}=${JSON.stringify(value).replaceAll('\\r', '')};`;
    }).join('');
    if (!('children' in node)) return `${node.type}{${seen}}`;
    const parts: string[] = [];
    let run = '';
    let isStart = true;
    const flush = (isEnd: boolean) => {
      let text = clean(run);
      if (isStart) text = text.trimStart();
      if (isEnd) text = text.trimEnd();
      if (text) parts.push(JSON.stringify(text));
      run = '';
    };
    for (const child of node.children as Nodes[]) {
      if (child.type === 'text') {
        run += child.value;
        continue;
      }
      const inner = read(child);
      // What's left out doesn't part the words around it.
      if (!inner) continue;
      flush(child.type === 'break');
      isStart = child.type === 'break';
      parts.push(inner);
    }
    flush(true);
    if (node.type === 'paragraph' && !parts.length) return '';
    return `${node.type}{${seen}}[${parts.join(',')}]`;
  };
  return read(tree);
}

function isAdded(before: Read, markdown: string, label: string, at: number, body: string): boolean {
  const result = readReferences(markdown);
  const one = find(result.references, label);
  return (
    one?.marks.length === 1 &&
    one.marks[0]?.start === at &&
    !isInDefinition(result.tree, at) &&
    one.definitions.length === 1 &&
    one.text === normal(body) &&
    isSameElsewhere(before, result, label)
  );
}

/** The places to try for a mark, best first. */
export function* places(
  markdown: string,
  read: Read,
  caret: number | null,
  isLink = false,
): Generator<number> {
  const prose = proseBlocks(read.tree);
  if (caret !== null) {
    let at = Math.max(0, Math.min(caret, markdown.length));
    // A block between --- lines at the start, which someone copied from a file. It has no blank
    // lines, which tells it from two lines across the page.
    const front =
      /^---\r?\n(?:[^\S\r\n]*\S[^\r\n]*\r?\n)*?---[ \t]*(?:\r?\n|$)/.exec(markdown)?.[0].length ??
      0;
    at = outside(markdown, read, Math.max(at, front));
    const line = markdown.slice(markdown.lastIndexOf('\n', at - 1) + 1, at);
    const rest = /^[^\r\n]*/.exec(markdown.slice(at))?.[0] ?? '';
    // On a blank line, the author of a mark most likely means the words above. A link can stand
    // there, and in a reference too.
    const isBlank = !line.trim() && !rest.trim();
    if ((isLink || !isBlank) && !isHidden(read.tree, at, isLink)) yield pastSign(markdown, at);
    // Then the end of the block with the cursor, and then of one before it.
    const here = prose.find(({ start, end }) => start <= at && at <= end);
    if (here) yield here.last;
    const before = prose.filter(({ last }) => last <= at).at(-1);
    if (before) yield before.last;
  }
  const end = prose.at(-1);
  if (end) yield end.last;
  // A paragraph of its own, for a text without words.
  yield markdown.trimEnd().length;
}

/**
 * The place, or the one after the indentation or the sign of a heading, a list or a table that it
 * stands before or in, because anything put there would undo it.
 */
export function pastSign(markdown: string, at: number): number {
  const start = markdown.lastIndexOf('\n', at - 1) + 1;
  const line = /^[^\r\n]*/.exec(markdown.slice(start))?.[0] ?? '';
  const sign =
    /^(?:[ \t]*(?:#{1,6}|(?:[-*+]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\])?|>)(?=[ \t])|[ \t]*\|)*[ \t]*/.exec(
      line,
    )?.[0] ?? '';
  return Math.max(at, start + sign.length);
}

/** True inside a block whose words readers don't see where they are. */
function isHidden(tree: Root, at: number, isLink: boolean): boolean {
  return (
    (!isLink && isInDefinition(tree, at)) ||
    tree.children.some((node) => {
      const [start, end] = rangeOf(node);
      return ['code', 'html', 'definition'].includes(node.type) && start < at && at < end;
    })
  );
}

/** The paragraphs, headings and table cells outside the references, in order. */
function proseBlocks(tree: Root): { start: number; end: number; last: number }[] {
  const blocks: { start: number; end: number; last: number }[] = [];
  visit(tree, (node) => {
    if (node.type === 'footnoteDefinition') return SKIP;
    if (node.type !== 'paragraph' && node.type !== 'heading' && node.type !== 'tableCell')
      return CONTINUE;
    const child = node.children.at(-1);
    const [start, end] = rangeOf(node);
    if (child) blocks.push({ start, end, last: rangeOf(child)[1] });
    return SKIP;
  });
  return blocks;
}

/** The caret, moved out of what a mark or a link would break in the middle of a line. */
export function outside(markdown: string, { tree, references }: Read, caret: number): number {
  let at = caret;
  const move = (start: number, end: number) => {
    if (start < at && at < end) at = end;
  };
  visit(tree, (node: Nodes, _, parent) => {
    const isInline =
      ['inlineCode', 'link', 'linkReference', 'image', 'imageReference'].includes(node.type) ||
      (node.type === 'html' && ['paragraph', 'heading', 'tableCell'].includes(parent?.type ?? ''));
    if (isInline) move(...rangeOf(node));
  });
  for (const { marks } of references) for (const { start, end } of marks) move(start, end);
  // Wiki links, and the signs around struck words, which the small parser doesn't know.
  for (const match of markdown.matchAll(/\[\[[^[\]\n]*\]\]|~{2,}/g))
    move(match.index, match.index + match[0].length);
  for (const { start, end } of bareAddresses(markdown, tree))
    move(start, start + markdown.slice(start, end).replace(/[.,;:!?)]+$/, '').length);
  return at;
}

// The words of a reference.

const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();

const URL_IN_TEXT = /https?:\/\/[^\s<>]+/gi;
const HAS_URL = /https?:\/\/[^\s<>]/i;

/** Percent-encodes what would end an address early, or what Markdown would read in it. */
function encodeAddress(url: string): string {
  return url.replace(
    /[\s()<>[\]{}|\\"`^]/g,
    (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  );
}

/** The address in a pasted Markdown link, without the title that it can have. */
function linkTarget(value: string): string | undefined {
  const inside = /^\[[^\]]*\]\((.*)\)$/s.exec(value)?.[1]?.trim();
  if (inside === undefined) return;
  // The title is found from the end, because a pattern with the spaces before it would try each
  // space of a long run again.
  const quote = inside.at(-1);
  const start = quote === '"' || quote === "'" ? inside.lastIndexOf(quote, inside.length - 2) : -1;
  return start > 0 && /\s/.test(inside.charAt(start - 1))
    ? inside.slice(0, start).trimEnd()
    : inside;
}

/**
 * The web address in what someone typed or pasted: with `https://` if it has none, and without
 * the spaces and line breaks that a copy can bring. An empty string for no address, and null for
 * words that are none.
 */
export function webAddress(value: string): string | null {
  let url = value.trim();
  // Pasted Markdown, or an address in angle brackets.
  url = linkTarget(url) ?? /^<(.*)>$/s.exec(url)?.[1] ?? url;
  // A run of spaces with a line break in it comes from wrapped text, so it's removed.
  url = url.replace(/\s+/g, (space) => (/[\r\n]/.test(space) ? '' : space)).trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) {
    // A path can have spaces, which a copy of a file name brings. A host name can't.
    if (!/^[^\s/:@?#]+\.[\p{L}\d-]{2,}(?::\d+)?(?:[/?#]|$)/u.test(url)) return null;
    url = `https://${url}`;
  }
  return /^https?:\/\/[^\s/?#]+(?:[/?#]|$)/i.test(url) ? encodeAddress(url) : null;
}

/** Backslashes before what Markdown would read as a sign, so readers see the words as typed. */
function escapeWords(words: string): string {
  return words
    .replace(/[\\`*[\]~]/g, '\\$&')
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    .replace(/<(?=[a-z/!?])/gi, '\\<')
    .replace(/&(?=#?\w+;)/g, '\\&');
}

/** An address without the punctuation after it, and without a bracket that closes none of its own. */
function withoutSentenceEnd(url: string): string {
  const count = (text: string, sign: string) => text.split(sign).length;
  let out = url;
  for (;;) {
    const last = out.at(-1) ?? '';
    const open = last === ')' ? '(' : last === ']' ? '[' : '';
    if (!/[.,;:!?"')\]]/.test(last) || (open && count(out, open) >= count(out, last))) return out;
    out = out.slice(0, -1);
  }
}

/** As `escapeWords`, with web addresses as links of their own. */
function escapeSource(words: string): string {
  let out = '';
  let last = 0;
  for (const match of words.matchAll(URL_IN_TEXT)) {
    const url = withoutSentenceEnd(match[0]);
    out += `${escapeWords(words.slice(last, match.index))}<${encodeAddress(url)}>`;
    last = match.index + url.length;
  }
  return out + escapeWords(words.slice(last));
}

/** A first sign that would make a heading, a list or a quote of the reference. */
const escapeStart = (text: string) =>
  text.replace(/^(?=[#>+=|-])/, '\\').replace(/^(\d{1,9})(?=[.)](?:\s|$))/, '$1\\');

const withPeriod = (text: string) => (!text || /[.!?…]$/.test(text) ? text : `${text}.`);

/** The Markdown of a reference that the form wrote: `[source](address), date.` */
export function referenceText({ source, address, date }: ReferenceFields): string {
  const words = oneLine(source);
  const url = webAddress(address) ?? '';
  const when = escapeWords(oneLine(date));
  // A link can't hold another one.
  const where = !url
    ? escapeStart(escapeSource(words))
    : words && !HAS_URL.test(words)
      ? // Markdown reads entities here, and not between < and >.
        `[${escapeWords(words)}](${url.replace(/&(?=#?\w+;)/g, '&amp;')})`
      : [escapeStart(escapeSource(words.replace(/(?<!\.)\.$/, ''))), `<${url}>`]
          .filter(Boolean)
          .join(', ');
  return withPeriod([where, when].filter(Boolean).join(', '));
}

const unescapeWords = (text: string) =>
  text.replace(/<(https?:\/\/[^\s<>]*)>/g, '$1').replace(/\\([!-/:-@[-`{-~])/g, '$1');

const DATE = new RegExp(
  String.raw`^(.+?), ((?:(?:[A-Z][a-z]+\.? (?:\d{1,2}, )?)|(?:\d{1,2} [A-Z][a-z]+ )|(?:(?:spring|summer|fall|autumn|winter|early|late|about|around|circa|c\.) ))?\d{4}s?|\d{4}-\d\d(?:-\d\d)?)\.?$`,
);

/**
 * The fields of a reference, from its Markdown. One that the form wouldn't write in the same way
 * goes into the first field as it is, so nothing that someone wrote by hand changes.
 */
export function referenceFields(text: string): ReferenceFields {
  const candidates: ReferenceFields[] = [];
  const add = (source = '', address = '', date = '') => {
    // The last period can be the one that the form added, or the date's own.
    for (const when of [date.replace(/\.$/, ''), date])
      candidates.push({ source: unescapeWords(source), address, date: unescapeWords(when) });
  };
  const linked = /^\[((?:\\.|[^[\]\\])+)\]\((https?:[^\s()<>]+)\)(?:, (.+))?\.?$/.exec(text);
  if (linked) add(linked[1], linked[2]?.replace(/&amp;/g, '&'), linked[3]);
  // With `s`, the last part takes any line break. Without it, a text with one would fail here
  // and be tried again from each address. Such a text stays as written, as the form writes none.
  const bare = /^(?:(.+), )??<(https?:[^\s<>]+)>(?:, (.+))?\.?$/s.exec(text);
  if (bare) add(bare[1], bare[2], bare[3]);
  const dated = DATE.exec(text);
  if (dated) add(dated[1], '', dated[2]);
  add(text.replace(/(?<=[^.])\.$/, ''));
  add(text);
  return (
    candidates.find(
      (fields) => (fields.source || fields.address) && referenceText(fields) === text,
    ) ?? {
      source: text,
      address: '',
      date: '',
      asWritten: true,
    }
  );
}

/** The words of a reference as a reader sees them, with the address of a link after its words. */
export function referencePlainText(markdown: string): string {
  const words = (node: Nodes): string => {
    if (node.type === 'text' || node.type === 'inlineCode') return node.value;
    if (node.type === 'break') return ' ';
    if (!('children' in node)) return '';
    const inner = node.children.map(words).join(node.type === 'root' ? ' ' : '');
    return node.type === 'link' && node.url !== inner ? `${inner} (${node.url})` : inner;
  };
  return oneLine(words(parseMarkdown(markdown))).replace(
    /\[\[(?:[^[\]|]*\|)?([^[\]|]*)\]\]/g,
    '$1',
  );
}
