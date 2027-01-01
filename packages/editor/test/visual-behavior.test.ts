import type { Node } from '@milkdown/prose/model';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  lostReferences,
  missingLine,
  pageLinksIn,
  topLevel,
  withLine,
} from '../src/visual/behavior.js';
import { offsetAt, positionAt } from '../src/visual/spot.js';
import { visualText } from '../src/visual/testing.js';

let visual: Awaited<ReturnType<typeof visualText>>;
beforeAll(async () => {
  visual = await visualText();
});
const parse = (markdown: string): Node => visual.parse(markdown);

describe('a line to write in', () => {
  it.each([
    ['Words.\n', false],
    ['- a list\n', false],
    ['', false],
    ['| a | b |\n|---|---|\n| 1 | 2 |\n', true],
    ['---\n', true],
    ['```\nx\n```\n', true],
    ['<!-- x -->\n', true],
    ['x[^1]\n\n---\n\n[^1]: A sign.\n', true],
  ])('%j', (markdown, isMissing) => {
    const doc = parse(markdown);
    expect(missingLine(doc) !== null).toBe(isMissing);
    const fixed = withLine(doc);
    expect(missingLine(fixed)).toBeNull();
    // The blocks are the same ones, so their Markdown stays.
    for (const node of doc.children) expect(fixed.children).toContain(node);
  });
});

describe('references that a change took away', () => {
  const lost = (before: string, now: string) =>
    lostReferences(parse(before), parse(now)).map(({ attrs }) => attrs.label as string);
  const TEXT = 'One.[^1] Two.[^2]\n\n[^1]: A.\n\n[^2]: B.\n';

  it('come back while something needs them', () => {
    expect(lost(TEXT, 'One.[^1] Two.[^2]\n\n[^2]: B.\n')).toEqual(['1']);
    expect(lost(TEXT, 'One.[^1] Two.[^2]\n')).toEqual(['1', '2']);
  });

  it('go together with all of their marks', () => {
    expect(lost(TEXT, 'One.[^1] Two.\n\n[^1]: A.\n')).toEqual([]);
    expect(lost(TEXT, '')).toEqual([]);
  });

  it('come back if nothing pointed to them, because nobody saw them go', () => {
    expect(lost('One.\n\n[^1]: A.\n', 'One\n')).toEqual(['1']);
  });

  it('may change', () => {
    expect(lost(TEXT, TEXT.replace('A.', 'New.'))).toEqual([]);
  });
});

describe('page links', () => {
  it('are found in words, and not in code or in another link', () => {
    const { schema } = visual;
    const paragraph = (marks: string[]) =>
      schema.topNodeType.create(null, [
        schema.nodes.paragraph?.create(
          null,
          schema.text(
            'See [[Elm Park|it]].',
            marks.map((name) => schema.mark(name, { href: 'https://x.example' })),
          ),
        ) as Node,
      ]);
    expect(pageLinksIn(paragraph([]))[0]?.nodes.map(({ type }) => type.name)).toEqual([
      'text',
      'wiki_link',
      'text',
    ]);
    expect(pageLinksIn(paragraph(['strong']))).toHaveLength(1);
    expect(pageLinksIn(paragraph(['inlineCode']))).toEqual([]);
    expect(pageLinksIn(paragraph(['link']))).toEqual([]);
  });
});

describe('the levels of headings', () => {
  it.each([
    ['', 2],
    ['## a\n\n# b\n', 2],
    ['# a\n\n## b\n', 1],
    ['> # a\n\n## b\n', 2],
  ])('%j', (markdown, level) => expect(topLevel(parse(markdown))).toBe(level));
});

describe('places', () => {
  const TEXT =
    'The **mill** stands.\n\n\n*   one\n*   two, and [the park](https://x.example)\n\n|a|b|\n|-|-|\n|c|d e|\n\nThe end.[^1]\n\n[^1]: A sign.\n';

  it.each(['The **mi', 'mill** st', '*   tw', 'two, and [the', '|d ', 'The end.'])(
    'goes to the visual text and back: %j',
    (words) => {
      const one = visual.open(TEXT);
      if (!one) throw new Error('unreadable');
      const written = one.text.write(one.doc);
      const offset = TEXT.indexOf(words) + words.length;
      const position = positionAt(one.doc, written, offset, parse);
      expect(position).not.toBeNull();
      const last = words.replace(/[*|[]/g, '').slice(-2);
      expect(one.doc.textBetween((position ?? 0) - last.trim().length, position ?? 0)).toBe(
        last.trim().length < last.length ? last.slice(-last.trim().length) : last,
      );
      expect(offsetAt(one.doc, written, position ?? 0, visual.writeBlocks)).toBe(offset);
    },
  );

  it('has none for what a reference says', () => {
    const one = visual.open(TEXT);
    if (!one) throw new Error('unreadable');
    const at = TEXT.indexOf('A sign');
    expect(positionAt(one.doc, one.text.write(one.doc), at, parse)).toBeNull();
  });

  it('is right even if the same words come twice', () => {
    const one = visual.open('same same\n\nsame same\n');
    if (!one) throw new Error('unreadable');
    const written = one.text.write(one.doc);
    const position = positionAt(one.doc, written, 15, parse);
    expect(position).toBe(16);
    expect(offsetAt(one.doc, written, 16, visual.writeBlocks)).toBe(15);
  });
});
