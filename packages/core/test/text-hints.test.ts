import { describe, expect, it } from 'vitest';
import { listReferences } from '../src/references.js';
import { readText, textHints } from '../src/text-hints.js';
import { applyEdits } from '../src/text-edits.js';

/** The words of each hint, and the text after its repair. */
const found = (text: string) =>
  textHints(text).map(({ words, start, end, fix }) => ({
    words,
    fixed: fix === undefined ? null : applyEdits(text, [{ start, end, text: fix }]),
  }));

describe('hints about the text', () => {
  it.each<[string, string, string | null]>([
    ['##History', 'needs a space after the # signs', '## History'],
    ['- one\n-two\n- three', 'needs a space after “-”', '- one\n- two\n- three'],
    ['1.one\n2.two', 'needs a space after “1.”', '1. one\n2.two'],
    ['•one', 'with “- ”', '- one'],
    ['  • one\r\n  • two', 'with “- ”', '  - one\r\n  • two'],
    ['See [[Elm Park for more.', 'has no “]]”', null],
    ['See [[Elm Park] now.', 'has no “]]”', 'See [[Elm Park]] now.'],
    ['See [Elm Park]] now.', 'two brackets at its start', 'See [[Elm Park]] now.'],
    ['Empty [[ ]] link.', 'no page between its brackets', null],
    [
      'The [park] (https://x.example) is here.',
      'space between its two parts',
      'The [park](https://x.example) is here.',
    ],
    ['A **bold word.', 'only one end', null],
    ['A bold word** here.', 'only one end', null],
    ['```\ncode', 'block of code that has no end', null],
    ['~~~~\ncode\n~~~', 'block of code that has no end', null],
    ['A fact.[^1]', 'doesn’t say where the fact comes from', null],
    ['A fact.\n\n[^1]: Unused.', 'Nothing in the text points to the reference “Unused.”', null],
    ['A.[^1]\n\n[^1]: One.\n[^1]: Two.', 'Two references have the label “1”', null],
    [
      '| a |\n| - |\n| [[Elm Park\\|the park] |',
      'has no “]]”',
      '| a |\n| - |\n| [[Elm Park\\|the park]] |',
    ],
    ['A [a \\] (b)] (https://x.example)', 'space between', 'A [a \\] (b)](https://x.example)'],
    ['A.\n\n[^1]: See [^1].', 'Nothing in the text points to', null],
  ])('finds the mistake in %j', (text, words, fixed) => {
    const hints = found(text);
    expect(hints[0]?.words).toContain(words);
    expect(hints[0]?.fixed).toBe(fixed);
    expect(hints[0]?.words).not.toMatch(/footnote/i);
  });

  it.each([
    'We met at #1 and use #harvestdays.',
    '#Heading',
    '-40 degrees that winter.',
    'Said by\n— Mark Twain',
    '*Italic* words\n- and a list',
    '1.5 miles\n- one',
    'A [[Elm Park]] and [[types/park|a park]].',
    'As it says [see [1]].',
    '`[[` and `**` and `[a] (https://x.example)`',
    '```\n##not\n•not\n[[not\n```',
    '<!-- ##note [[draft -->',
    '2**10 is 1024.',
    'A rating of *** stars.',
    '\\*\\*not bold and \\[\\[not a link',
    '**Bold** and **more\nbold** here.',
    'Text [sic] (see below).',
    'A.[^1] B.[^1]\n\n[^1]: One.\n\n    Two.',
    '| a | b |\n| - | - |\n| **c** | [[d\\|e]] |',
    '[minutes][1] (https://x.example)\n\n[1]: https://y.example',
  ])('finds nothing in %j', (text) => expect(found(text)).toEqual([]));

  it('reads the references and the hints together', () => {
    const text = 'A.[^1] B.\n\n##C\n\n[^1]: One.';
    expect(readText(text)).toEqual({ references: listReferences(text), hints: textHints(text) });
  });

  it('marks what may only be unfinished', () => {
    expect(textHints('[[Elm')[0]?.isUnfinished).toBe(true);
    expect(textHints('##Elm')[0]?.isUnfinished).toBeUndefined();
  });

  it('is in the order of the text', () => {
    const hints = textHints('A.[^9]\n\n##B');
    expect(hints.map(({ start }) => start)).toEqual([2, 8]);
  });
});
