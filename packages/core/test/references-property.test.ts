import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/markdown.js';
import {
  addReference,
  changeReference,
  listReferences,
  removeReference,
  useReference,
} from '../src/references.js';
import { applyEdits, asOneEdit } from '../src/text-edits.js';
import type { Edit } from '../src/text-edits.js';

const LABELS = ['1', '2', 'courier-1987', 'note_1', 'a:b', 'B'];

/** Blocks where `@` stands for a place that can hold a mark. */
const BLOCKS = [
  'Words about the mill@ by the river@.',
  '@ The tower@   @. Hello',
  '## The old bridge@',
  '- one@\n- two@ - not a list',
  '- [x] done@\n- [ ] open',
  '1. first@\n2. second',
  '> A quote@\n> goes on@.',
  '| Site | Note |\n| - | - |\n| https://x.example | Old@ |',
  'Use `https://x.example`@ and `[^1]`.',
  'See https://x.example/a @ and [the site](https://x.example)@.',
  '[https://x.example](https://x.example)@.',
  '**Bold**@ and *slanted@* with [[Elm Park]]@.',
  '```\ncode [^1]\n```',
  '    indented code',
  '---',
  '@ - not a list',
  'In\n1951. It reached@ the bridge.',
  'A \\[^1\\] that is words@, and one without a line[^zz].',
  'Line one@\\\nline two@',
];

const DEFINITIONS = [
  (label: string) => `[^${label}]: The Courier, 1987.`,
  (label: string) => `[^${label}]: Two lines\n    of words@.`,
  (label: string) => `> [^${label}]: In a quote.\n> More.`,
  (label: string) => `- [^${label}]: In a list.`,
  (label: string) => `[^${label}]: First.\n\n[^${label}]: Second.`,
];

/** The same numbers on every run, so a failure can be found again. */
function random(seed: number) {
  let state = seed;
  return (count: number) => {
    state = (state * 48271) % 2147483647;
    return state % count;
  };
}

function page(seed: number) {
  const next = random(seed);
  const pick = <T>(all: readonly T[]) => all[next(all.length)] as T;
  const labels = LABELS.slice(next(LABELS.length)).slice(0, 1 + next(3));
  const blocks = Array.from({ length: 1 + next(4) }, () => pick(BLOCKS));
  for (const label of labels) {
    const definition = (next(3) ? DEFINITIONS[0]! : pick(DEFINITIONS))(label);
    blocks.splice(next(3) ? blocks.length : next(blocks.length + 1), 0, definition);
  }
  let text = '';
  for (const [i, block] of blocks.entries())
    text += (i ? pick(['\n\n', '\n\n', '\n\n', '\n']) : '') + block;
  text = text.replace(/@/g, () => (next(3) ? '' : `[^${pick(labels)}]`));
  text += pick(['', '\n', '\n\n', '   ']);
  const newline = next(4);
  if (newline === 1) text = text.replace(/\n/g, '\r\n');
  if (newline === 2) text = text.replace(/\n/g, () => pick(['\n', '\r\n']));
  return { text, next, pick };
}

/**
 * What readers see, without one reference: the text with the labels of the other marks in place
 * of their numbers, and the words of the other references.
 */
function seen(markdown: string, label: string): string {
  const { html } = renderMarkdown(markdown, { siteOrigin: 'https://anytown.example' });
  const isOther = (other: string) =>
    decodeURIComponent(other).toLowerCase() !== label.toLowerCase();
  const clean = (part: string) =>
    part
      .replace(/<a [^>]*data-footnote-backref[^]*?<\/a>/g, '')
      .replace(
        /<sup><a href="#user-content-fn-([^"]*)"[^>]*>\d+<\/a><\/sup>/g,
        (_, other: string) => (isOther(other) ? `{${other}}` : ''),
      )
      .replaceAll(`[^${label}]`, '')
      .replace(/ id="[^"]*"/g, '')
      .replace(/\s+/g, ' ')
      .replace(/ (?=[.,;:!?)<])|(?<=>) /g, '')
      .replace(/<p><\/p>/g, '')
      .trim();
  const [body = '', notes = ''] = html.split('<section data-footnotes');
  const items = [...notes.matchAll(/<li id="user-content-fn-([^"]*)">([^]*?)<\/li>\n/g)]
    .filter(([, other = '']) => isOther(other))
    .map(([, other, words = '']) => `${other}: ${clean(words)}`)
    .sort();
  return [clean(body), ...items].join('\n');
}

function check(seed: number) {
  const { text, next, pick } = page(seed);
  const fields = { source: 'New', address: '', date: '' };
  const caret = next(text.length + 1);
  const one = pick(listReferences(text).length ? listReferences(text) : [null]);
  const results: [string, string, readonly Edit[] | null | undefined][] = [
    ['add', '', addReference(text, caret, fields)?.edits],
  ];
  if (one)
    results.push(
      ['use', one.label, useReference(text, caret, one.label)?.edits],
      ['change', one.label, changeReference(text, one.label, fields)],
      ['remove', one.label, removeReference(text, one.label)],
    );
  let done = 0;
  for (const [action, label, edits] of results) {
    if (!edits) continue;
    done++;
    const result = applyEdits(text, edits);
    const added = listReferences(result).find((other) => other.text === 'New.');
    const without = label || added?.label || '';
    const about = JSON.stringify({ seed, action, label: without, caret, text, result });
    const [before, after] = [seen(text, without), seen(result, without)];
    // A reference that shows again brings those that only its own words point to.
    if (action === 'use')
      expect(after.split('\n'), about).toEqual(expect.arrayContaining(before.split('\n')));
    else expect(after, about).toBe(before);
    expect(applyEdits(text, [asOneEdit(text, edits)]), about).toBe(result);
  }
  return done;
}

describe('changing references in all kinds of texts', () => {
  it('leaves everything else as readers saw it', () => {
    let done = 0;
    for (let seed = 1; seed <= 200; seed++) done += check(seed);
    // A check that refuses every edit would keep the text as it is too.
    expect(done).toBeGreaterThan(400);
  }, 60_000);
});
