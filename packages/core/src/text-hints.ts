/**
 * Likely mistakes in the Markdown of a page, in the words that its author reads. They only help:
 * nothing here stops anyone from publishing.
 */
import type { Nodes } from 'mdast';
import { visit } from 'unist-util-visit';
import { parseMarkdown, rangeOf } from './markdown-tree.js';
import { readReferences, referencePlainText } from './references.js';
import type { Reference } from './references.js';

export interface TextHint {
  /** Where the problem is in the text. */
  start: number;
  end: number;
  words: string;
  /** What takes the place of the text from `start` to `end`, if that repairs it safely. */
  fix?: string;
  /** True for something that looks like this while its author is still typing it. */
  isUnfinished?: boolean;
}

const short = (text: string) => {
  const line = text.trim();
  return line.length > 40 ? `${line.slice(0, 40).trimEnd()}…` : line;
};

/** Spaces in place of what no rule may read, with the line breaks kept. */
function masked(text: string, ranges: readonly [number, number][]): string {
  const parts: string[] = [];
  let done = 0;
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (end <= done) continue;
    const from = Math.max(start, done);
    parts.push(text.slice(done, from), text.slice(from, end).replace(/[^\r\n]/g, ' '));
    done = end;
  }
  parts.push(text.slice(done));
  return parts.join('');
}

export function textHints(markdown: string): TextHint[] {
  return readText(markdown).hints;
}

/**
 * The references and the hints of a text. The editor shows both, and reading a long text takes a
 * moment, so this reads it once.
 */
export function readText(markdown: string): { references: Reference[]; hints: TextHint[] } {
  const hints: TextHint[] = [];
  const skipped: [number, number][] = [];
  const tree = parseMarkdown(markdown);
  visit(tree, (node: Nodes) => {
    if (node.type !== 'code' && node.type !== 'inlineCode' && node.type !== 'html') return;
    const [start, end] = rangeOf(node);
    skipped.push([start, end]);
    const source = markdown.slice(start, end);
    const fence = /^(`{3,}|~{3,})/.exec(source)?.[1];
    if (node.type !== 'code' || !fence) return;
    const last =
      source
        .trimEnd()
        .split('\n')
        .at(-1)
        ?.replace(/^[ \t>]*/, '') ?? '';
    const isClosed = source.includes('\n') && last.startsWith(fence) && /^[`~]+$/.test(last.trim());
    if (!isClosed)
      hints.push({
        start,
        end: start + fence.length,
        words: `“${fence}” starts a block of code that has no end, so the rest of the page shows as code.`,
        isUnfinished: true,
      });
  });
  // Escaped signs are meant as they are.
  for (const match of markdown.matchAll(/\\[!-/:-@[-`{-~]/g))
    skipped.push([match.index, match.index + 2]);

  const plain = masked(markdown, skipped);
  const lines = plain.split('\n');
  let offset = 0;
  lines.forEach((ending, i) => {
    const line = ending.replace(/\r$/, '');
    const start = offset;
    offset += ending.length + 1;
    const original = markdown.slice(start, start + line.length);
    const add = (from: number, to: number, words: string, more: Partial<TextHint> = {}) =>
      hints.push({ start: start + from, end: start + to, words, ...more });
    const rewrite = (words: string, fix: string) => add(0, line.length, words, { fix });

    // "#1" and "#harvestdays" are words. Two signs or more are a heading that lacks its space.
    const heading = /^(#{2,6})(?=[^#\s])/.exec(line)?.[1];
    if (heading)
      rewrite(
        `“${short(original)}” needs a space after the # signs to become a heading.`,
        `${heading} ${original.slice(heading.length)}`,
      );
    // A list sign against its word counts only next to another line of a list.
    const glued = /^([ \t]*)([-+]|\*(?![^*]*\*)|\d{1,2}[.)])(?=\p{L})/u.exec(line);
    const isItem = (at: number) =>
      /^[ \t]*(?:[-*+](?![-*+])|\d{1,2}[.)])[ \t]*\p{L}/u.test(lines[at] ?? '');
    if (glued && (isItem(i - 1) || isItem(i + 1))) {
      const [whole, space = '', sign = ''] = glued;
      rewrite(
        `“${short(original)}” needs a space after “${sign}” to become part of the list.`,
        `${space}${sign} ${original.slice(whole.length)}`,
      );
    }
    const bullet = /^[ \t]*([•‣◦▪])[ \t]*(?=\S)/.exec(line);
    if (bullet)
      rewrite(
        `Start “${short(original)}” with “- ” to make it part of a list.`,
        original.replace(/^([ \t]*)[•‣◦▪][ \t]*/, '$1- '),
      );

    for (const { index } of line.matchAll(/\[\[(?![^[\]\n]*\]\])/g)) {
      const found = /^\[\[([^[\]\n]*)(\](?!\]))?/.exec(line.slice(index));
      // From the text as it is, which keeps a `\|` of a table.
      const name = original.slice(index + 2, index + 2 + (found?.[1]?.length ?? 0)).trim();
      const words = `The link that starts with “[[${short(name)}” has no “]]” at its end.`;
      if (found?.[2]) add(index, index + found[0].length, words, { fix: `[[${name}]]` });
      else add(index, line.length, words, { isUnfinished: true });
    }
    for (const { index, 0: whole } of line.matchAll(/(?<!\[)\[(?![[^])[^[\]\n]+\]\]/g)) {
      // The second bracket can close one that stands further left, as in "[see [1]]".
      const before = line.slice(0, index);
      if (before.split('[').length !== before.split(']').length) continue;
      add(
        index,
        index + whole.length,
        `The link “${short(whole)}” needs two brackets at its start.`,
        {
          fix: `[${original.slice(index, index + whole.length)}`,
        },
      );
    }
    for (const { index, 0: whole } of line.matchAll(/\[\[[ \t]*\]\]/g))
      if (original.slice(index, index + whole.length) === whole)
        add(index, index + whole.length, 'A link has no page between its brackets.', {
          isUnfinished: true,
        });
    for (const match of line.matchAll(
      /(?<!\])\[(?!\^)([^[\]\n]+)\][ \t]+\((https?:\/\/[^\s()]+)\)/g,
    )) {
      const [whole, shown = ''] = match;
      const source = original.slice(match.index, match.index + whole.length);
      add(
        match.index,
        match.index + whole.length,
        `The link “${short(shown)}” has a space between its two parts.`,
        { fix: source.replace(/\][ \t]+\((?=https?:)/, '](') },
      );
    }
  });

  // What the parser left as two stars in the words has no partner.
  visit(tree, 'text', (node) => {
    const [start, end] = rangeOf(node);
    const source = plain.slice(start, end);
    const found = /(?<![*\d\p{L}])\*\*(?=[\p{L}“"])|(?<=[\p{L}.!?”"])\*\*(?![*\d\p{L}])/u.exec(
      source,
    );
    if (found)
      hints.push({
        start: start + found.index,
        end: start + found.index + 2,
        words: `“${short(source.slice(Math.max(0, found.index - 20), found.index + 22))}” has “**” at only one end of the bold words.`,
        isUnfinished: true,
      });
  });

  const { references } = readReferences(markdown, tree);
  for (const { label, number, text: words, marks, definitions } of references) {
    const [mark] = marks;
    const [first, second] = definitions;
    if (mark && !words)
      hints.push({
        ...mark,
        words: `The reference “${label}” doesn’t say where the fact comes from yet.`,
        isUnfinished: true,
      });
    if (number === null && first)
      hints.push({
        ...first,
        words: `Nothing in the text points to the reference “${short(referencePlainText(words ?? '') || label)}”, so readers don’t see it.`,
        isUnfinished: true,
      });
    if (second)
      hints.push({
        ...second,
        words: `Two references have the label “${label}”, so readers see only the first one.`,
      });
  }
  return { references, hints: hints.sort((a, b) => a.start - b.start) };
}
