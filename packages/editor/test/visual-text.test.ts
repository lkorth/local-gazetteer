import { renderMarkdown } from '@local-gazetteer/core';
import type { Node } from '@milkdown/prose/model';
import { beforeAll, describe, expect, it } from 'vitest';
import { WHOLE_TEXT } from '../src/visual/composition.js';
import { shapesOf } from '../src/visual/meaning.js';
import { visualText } from '../src/visual/testing.js';

/**
 * The visual editor writes only the blocks that someone changed (decision 0037). These tests go
 * through the same code as the editor on the page. What readers see comes from `renderMarkdown`,
 * so a mistake in our own reading of a text can't hide itself.
 */

type Visual = Awaited<ReturnType<typeof visualText>>;
type Open = NonNullable<ReturnType<Visual['open']>>;
let visual: Visual;
beforeAll(async () => {
  visual = await visualText();
});

/** The HTML without the ids of headings, which come from their words and change with them. */
const render = (markdown: string) =>
  renderMarkdown(markdown, { siteOrigin: 'https://anytown.example' })
    .html.replace(/(<h[1-6]) id="[^"]*"/g, '$1')
    .replace(/\s+/g, ' ');

function open(markdown: string): Open {
  const one = visual.open(markdown);
  if (!one) throw new Error(`Left to the text box: ${markdown}`);
  return one;
}

/** The end of each piece of text that someone can type in, with the block that it's in. */
function ends(doc: Node): { pos: number; block: Node; text: Node }[] {
  const found: { pos: number; block: Node; text: Node }[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock)
      found.push({
        pos: pos + 1 + node.content.size,
        block: doc.child(doc.resolve(pos + 1).index(0)),
        text: node,
      });
  });
  return found;
}

/** Texts that people write or paste, and syntax that no tool of the editor makes. */
const ODD: Record<string, string> = {
  'a nested list': '- one\n  - two\n    - three\n- four\n',
  'a wide nested list': '*   one\n    *   two\n\n    more of two\n*   three\n',
  'loose and tight items': '1. one\n\n2. two\n3. three\n',
  'numbers from 3 with brackets': '3) three\n4) four\n',
  'ones all the way': '1. one\n1. two\n1. three\n',
  tasks: '- [ ] open\n- [x] done\n',
  'a list right below a line': 'Hours:\n- Mon\n- Tue\n',
  'two lists in a row': '- a\n\n* b\n',
  'an empty item': '- \n- a\n',
  'a table without outer lines': 'a | b\n--- | :-:\n1 | 2\n',
  'a table with a link': '| a | b |\n|-|-|\n| [[Elm Park\\|the park]] | x \\| y |\n',
  'a table with a backslash in a link':
    '| a | b |\n|-|-|\n| [[Elm Park\\\\\\|the park]] | [[Oak\\*Hill]] |\n',
  'a table with a short row': '| a | b |\n|---|---|\n| 1 |\n',
  'code in a table': '| `a\\|b` | c |\n|---|---|\n| x<br>y | z |\n',
  'links to pages': 'See [[Elm Park]], [[Elm Park|the park]] and [[ elm park | The Park ]].\n',
  'links with a backslash': 'See [[Elm\\\\*Park]], [[Elm Park|the\\\\_park]] and [[C:\\Oak]].\n',
  'links to sections':
    'See [[Elm Park#History]], [[#History|above]] and [[#1920s]].\n\n## History\n',
  'a link without an end': 'See [[Elm Park and more.\n',
  'bold links': '**[[Elm Park]]** and *[[Oak]]*\n',
  addresses:
    '[a](<https://x.example/a b(c)>) <https://x.example/?q=1&r=[2]> https://x.example/a_b?x=*y*\n',
  'an email address': 'Write to a@b.example or www.x.example.\n',
  'a link with a definition': 'See [the site][s] and [s].\n\n[s]: https://x.example "Title"\n',
  'only a definition': '[s]: https://x.example\n',
  'a definition in the middle': 'One [s].\n\n[s]: https://x.example\n\nTwo\n',
  'a link with a title': '[a](https://x.example \'A "title"\')\n',
  'HTML in a line': 'H<sub>2</sub>O and a line<br>break <!-- note -->\n',
  'a block of HTML': '<div align="center">\n\n**hi**\n\n</div>\n',
  'a comment': 'One\n\n<!-- for\neditors -->\n\nTwo\n',
  'a comment without an end': 'One\n\n<!-- for editors\n\nTwo\n',
  'HTML in a list': '- <div>x</div>\n- b\n',
  references: 'A fact.[^b] More.[^1]\n\n[^1]: One.\n[^b]: See [[Elm Park]].\n\n    More.\n',
  'a mark without its reference': 'A fact.[^9]\n',
  'an old heading': 'Title\n===\n\n## Sub ##\n',
  'empty headings': '#\n\n## \n\nx\n',
  'line breaks': 'a  \nb\\\nc\nd\n',
  code: '    indented\n\n~~~js title\nx\n~~~\n',
  'code without an end': 'a\n\n```\nx\n',
  'code in a quote': '> ```\n> x\n> ```\n',
  'a line across': 'a\n\n***\n\nb\n',
  'signs of Markdown':
    '1986\\. 5 * 3 * 2, snake_case_word, a\\*b, #1, + plus, 50% & more, C:\\temp\n',
  entities: 'Caf&eacute; &copy; 2026&nbsp;x\n',
  'Windows line endings': 'One\r\n\r\n- a\r\n- b\r\n\r\n```\r\nx\r\ny\r\n```\r\n',
  'bullets from a document': '• one\n• two\n',
  'struck words': '~~gone~~ ~one~\n',
  'a photo in a sentence': 'See ![a \\[b](/media/8ba9f0c179bec1d819657d1385e4865e) there\n',
  'a picture from elsewhere': '![x](https://x.example/a.png)\n',
  'a lazy quote': '> a\nb\n> - c\n',
  frontmatter: '---\ntitle: x\nareas: y\n---\n\nHi\n',
  nothing: '',
  'only blank lines': '\n \n\n',
  'no line break at the end': 'One\n\nTwo',
  'many blank lines': '\n\nOne\n\n\n\nTwo   \n \nThree\n\n\n',
};

describe('a text that nobody changes', () => {
  it.each(Object.entries(ODD))('stays as it is: %s', (_, markdown) => {
    expect(open(markdown).markdown).toBe(markdown);
  });
});

describe('one changed block', () => {
  it.each(Object.entries(ODD))('leaves the rest as it is: %s', (_, markdown) => {
    const one = open(markdown);
    const { doc } = one;
    const before = one.text.write(doc);
    for (const { pos, block, text } of ends(one.doc)) {
      const place = before.places[before.nodes.indexOf(block)];
      if (!place) continue;
      const { from, to } = place;
      one.change((tr) => tr.insertText('Zebra', pos));
      const now = one.settle();
      const isHidden = markdown.includes('<!-- for editors\n');
      if (!isHidden) expect(now.problem?.textContent).toBeUndefined();
      expect(now.markdown.startsWith(markdown.slice(0, from))).toBe(true);
      expect(now.markdown.endsWith(markdown.slice(to))).toBe(true);
      expect(now.markdown.length).toBeGreaterThanOrEqual(from + markdown.length - to);
      expect(now.markdown.split('Zebra')).toHaveLength(2);
      // Next to a photo, words change how the photo shows. An address takes the word in.
      if (!/!\[|https?:|@/.test(markdown) && text.content.size)
        expect(render(now.markdown).replace('Zebra', '')).toBe(render(markdown));
      // Without an undo, an address keeps what a word next to it did.
      if (/https?:|@/.test(markdown))
        one.change((tr) =>
          tr.replaceWith(0, tr.doc.content.size, doc.content).setMeta(WHOLE_TEXT, true),
        );
      else one.change((tr) => tr.delete(pos, pos + 5));
      expect(one.markdown).toBe(markdown);
    }
  });

  it('writes signs as words, and keeps the kind of its list', () => {
    const one = open('* a\n* b\n\nEnd\n');
    one.change((tr) => tr.insertText(' 5*3 [x] <b>', 4));
    expect(one.markdown).toBe('* a 5\\*3 \\[x] \\<b>\n* b\n\nEnd\n');
  });
});

describe('a text that the editor can’t write again', () => {
  it.each([
    ['a table without rows', '| a | b |\n|---|---|\n'],
    ['a row with too many cells', '| a | b |\n|---|---|\n| 1 | 2 | 3 |\n'],
    ['a reference of two lines in a quote', '> A fact.[^9]\n>\n> [^9]: Two\n> lines\n'],
    ['bold signs that overlap', '**a**b **"q"**c *a**b**c*\n'],
  ])('stays in the text box: %s', (_, markdown) => {
    expect(visual.open(markdown)).toBeNull();
  });
});

describe('blocks that come and go', () => {
  const block = (markdown: string) => visual.parse(markdown).child(0);
  const startOf = (doc: Node, index: number) =>
    doc.children.slice(0, index).reduce((sum, node) => sum + node.nodeSize, 0);
  const remove = (one: Open, index: number) =>
    one.change((tr) => {
      const from = startOf(one.doc, index);
      return tr.delete(from, from + one.doc.child(index).nodeSize);
    });
  const insert = (one: Open, index: number, markdown: string) =>
    one.change((tr) => tr.insert(startOf(one.doc, index), block(markdown)));
  const settled = (one: Open) => one.settle();

  it('keeps the blank lines around the others', () => {
    const one = open('One\n\n\n\nTwo\n\nThree  \n \nFour\n\n');
    remove(one, 1);
    expect(one.markdown).toBe('One\n\n\n\nThree  \n \nFour\n\n');
    insert(one, 1, 'New');
    expect(one.markdown).toBe('One\n\n\n\nNew\n\nThree  \n \nFour\n\n');
    insert(one, 0, 'First');
    insert(one, 5, 'Last');
    expect(one.markdown).toBe('First\n\nOne\n\n\n\nNew\n\nThree  \n \nFour\n\nLast\n\n');
  });

  it('puts a blank line where two blocks would become one', () => {
    const list = open('Hours:\n- Mon\n\nEnd\n');
    remove(list, 1);
    expect(list.markdown).toBe('Hours:\n\nEnd\n');
    const line = open('Hours:\n- Mon\n\nEnd\n');
    remove(line, 1);
    insert(line, 1, 'Words');
    expect(settled(line).markdown).toBe('Hours:\n\nWords\n\nEnd\n');
  });

  it('gives a new list next to an old one another sign', () => {
    const one = open('- a\n\nWords\n\n- b\n');
    insert(one, 1, '- new');
    const { markdown, problem } = settled(one);
    expect(problem).toBeNull();
    expect(render(markdown).match(/<ul>/g)).toHaveLength(3);
  });

  it('ends code that has no end before something new', () => {
    const one = open('a\n\n```\nx\n');
    insert(one, 2, 'After');
    expect(settled(one).markdown).toBe('a\n\n```\nx\n```\n\nAfter\n');
  });

  it('says so if a comment without an end hides new words', () => {
    const one = open('One\n\n<!-- for editors\n');
    const before = one.settle();
    insert(one, 2, 'After');
    expect(one.settleNear(before).problem?.type.name).toBe('html_block');
    const { markdown, problem } = settled(one);
    expect(problem?.type.name).toBe('html_block');
    expect(markdown).toBe('One\n\n<!-- for editors\n\n\nAfter\n');
  });

  it('keeps each link definition once', () => {
    const text = 'One [s].\n\n[s]: https://x.example\n\nTwo\n\n[t]: https://t.example\n\nThree\n';
    for (const index of [0, 1, 2]) {
      const one = open(text);
      remove(one, index);
      for (const line of ['[s]: https://x.example\n', '[t]: https://t.example\n'])
        expect(one.markdown.split(line)).toHaveLength(2);
      insert(one, index, 'New');
      for (const line of ['[s]: https://x.example\n', '[t]: https://t.example\n'])
        expect(one.markdown.split(line)).toHaveLength(2);
      expect(shapesOf(visual.parse(one.markdown))).toEqual(shapesOf(one.doc));
    }
  });

  it('starts a page that has no words yet', () => {
    for (const [before, after] of [
      ['', 'New'],
      ['\n\n', 'New'],
      ['[s]: https://x.example', '[s]: https://x.example\n\nNew'],
    ] as const) {
      const one = open(before);
      one.change((tr) => tr.replaceWith(0, tr.doc.content.size, block('New')));
      expect(one.markdown).toBe(after);
    }
    const all = open('One\n\nTwo\n');
    all.change((tr) =>
      tr.replaceWith(0, tr.doc.content.size, visual.schema.nodes.paragraph!.create()),
    );
    expect(all.markdown).toBe('');
  });
});

describe('link definitions next to a changed block', () => {
  const startOf = (doc: Node, index: number) =>
    doc.children.slice(0, index).reduce((sum, { nodeSize }) => sum + nodeSize, 0);
  const words = (text: string) => [
    visual.schema.nodes.paragraph!.create(null, visual.schema.text(text)),
  ];
  const DEFINITION = '[s]: https://x.example';
  it.each([
    ['above a list', `${DEFINITION}\n- one\n`, 0, '(hello)', `${DEFINITION}\n\n(hello)\n`],
    [
      'below a heading at the end',
      `See [s].\n\nMiddle\n\n# Heading\n${DEFINITION}\n`,
      2,
      'Heading',
      `See [s].\n\nMiddle\n\nHeading\n\n${DEFINITION}\n`,
    ],
    [
      'below a heading in the middle',
      `See [s].\n\n# Heading\n${DEFINITION}\n\nEnd`,
      1,
      'Heading',
      `See [s].\n\nHeading\n\n${DEFINITION}\n\nEnd`,
    ],
    [
      'above a list in the middle',
      `One\n\n${DEFINITION}\n- item`,
      1,
      '"note"',
      `One\n\n${DEFINITION}\n\n"note"`,
    ],
    [
      'above words that stay words',
      `One\n\n${DEFINITION}\nWords\n`,
      1,
      "'note'",
      `One\n\n${DEFINITION}\n\n'note'\n`,
    ],
  ])('stay one: %s', (_, markdown, index, now, after) => {
    const one = open(markdown);
    const before = one.settle();
    one.change((tr) => {
      const from = startOf(tr.doc, index);
      return tr.replaceWith(from, from + tr.doc.child(index).nodeSize, words(now));
    });
    expect(one.settleNear(before)).toMatchObject({ markdown: after, problem: null });
    expect(one.settle()).toMatchObject({ markdown: after, problem: null });
  });

  it('keep their order, because the first one of a name counts', () => {
    const one = open(
      'See [s].\n\n[s]: https://first-long.example\n\nMiddle\n\n[s]: https://b.example\n\nEnd',
    );
    one.change((tr) => tr.delete(startOf(tr.doc, 1), startOf(tr.doc, 2)));
    expect(one.markdown).toBe(
      'See [s].\n\n[s]: https://first-long.example\n\n[s]: https://b.example\n\nEnd',
    );
  });

  it('stay on lines of their own when all words go', () => {
    const one = open(
      '[a]: https://a.example\n\nOne\n\n[b]: https://b.example\n\nTwo\n\n[c]: https://c.example',
    );
    one.change((tr) =>
      tr.replaceWith(0, tr.doc.content.size, visual.schema.nodes.paragraph!.create()),
    );
    expect(one.markdown).toBe(
      '[a]: https://a.example\n\n[b]: https://b.example\n\n[c]: https://c.example',
    );
  });
});

describe('what people type', () => {
  const add = (one: Open, ...content: Node[]) =>
    one.change((tr) =>
      tr.insert(tr.doc.content.size, visual.schema.nodes.paragraph!.create(null, content)),
    );

  it('has nothing to say about a line with only spaces', () => {
    for (const content of [
      [visual.schema.text('  ')],
      [visual.schema.nodes.hardbreak!.create()],
      [visual.schema.text(' '), visual.schema.nodes.hardbreak!.create()],
    ]) {
      const one = open('Hello\n');
      const before = one.settle();
      add(one, ...content);
      expect(one.settleNear(before)).toMatchObject({ markdown: 'Hello\n', problem: null });
      expect(one.settle()).toMatchObject({ markdown: 'Hello\n', problem: null });
    }
  });

  it.each([
    ['Write to me@x.example', 'mailto:me@x.example'],
    ['Write to me@x.example today.', 'mailto:me@x.example'],
    ['email: a@b.example.', 'mailto:a@b.example'],
    ['www.x.example', 'http://www.x.example'],
    ['See www.x.example/a_b, or not', 'http://www.x.example/a_b'],
    ['See https://x.example/a_b', 'https://x.example/a_b'],
    ['See (https://x.example/a_(b)).', 'https://x.example/a_(b)'],
  ])('is a link if readers see one: %s', (typed, address) => {
    const one = open('One\n');
    add(one, visual.schema.text(typed));
    const { markdown, problem } = one.settle();
    expect(problem).toBeNull();
    // A bracket at the end of an address needs signs around it.
    expect(markdown.replace(/[<>]/g, '')).toBe(`One\n\n${typed}\n`);
    expect(render(markdown)).toContain(`href="${address}"`);
    const links: unknown[] = [];
    one.doc.descendants(({ marks }) => void marks.forEach(({ attrs }) => links.push(attrs.href)));
    expect(links).toEqual([address]);
    expect(one.doc.lastChild?.textContent).toBe(typed);
  });
});

describe('a link with its own words next to the same address', () => {
  it('stays when the address or its surroundings change', () => {
    for (const text of [
      'The [mill](https://x.example/a), see https://x.example/a today.\n',
      'The https://x.example/a and the [mill](https://x.example/a) today.\n',
    ]) {
      const size = open(text).doc.content.size;
      const before = open(text).doc.textContent;
      const mill = before.indexOf('mill') + 1;
      for (let at = 1; at < size; at++) {
        // A change of the words themselves is another matter.
        if (at >= mill && at <= mill + 4) continue;
        for (const change of ['type', 'delete']) {
          const one = open(text);
          one.change((tr) =>
            change === 'type' ? tr.insertText('X', at) : tr.delete(at, Math.min(at + 1, size - 1)),
          );
          expect(one.settle().markdown, `${change} at ${at}`).toContain(
            '[mill](https://x.example/a)',
          );
        }
      }
    }
  });
});

// Random texts and random changes. The seeds are fixed, so a failure comes back.

const BLOCKS = [
  'Words about the mill and the river.',
  'A fact.[^1] Another one.[^2]',
  'Two lines\nof one paragraph.  ',
  '## The old bridge',
  '### Steps ###',
  '- one\n- two\n- three',
  '*   wide\n\n*   list',
  '1. first\n2. second',
  '> A quote\n> goes on.',
  '|Site|Note|\n|-|-|\n|Mill|Old|',
  '**Bold**, __also__, *slanted* and `code`.',
  'See [[Elm Park|the park]] and [the site](https://x.example).',
  'See [the other site][s].',
  'See [a third site][t].',
  'Write to me@x.example, or see www.x.example.',
  '```\ncode\n\nmore\n```',
  '***',
  '<!-- a note -->',
  '![The mill](/media/8ba9f0c179bec1d819657d1385e4865e)',
  'The same line.',
  'The same line.',
];
const TAIL = ['[^1]: The Courier, 1987.', '[^2]: A sign at the gate.', '[s]: https://s.example'];

function random(seed: number) {
  let state = seed;
  return (count: number) => {
    state = (state * 48271) % 2147483647;
    return state % count;
  };
}

describe('random texts', () => {
  it('keeps every other block, once, in its place', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const next = random(seed * 7919);
      const gap = () => ['\n\n', '\n\n', '\n\n\n', '\n \n'][next(4)] as string;
      const parts = Array.from(
        { length: 2 + next(6) },
        () => BLOCKS[next(BLOCKS.length)] as string,
      );
      const at = next(4) ? parts.length : next(parts.length);
      parts.splice(at, 0, ...TAIL);
      // A definition right above or below a block, without a blank line. Only some blocks can have
      // one below them, and the others would take it in.
      const spot = next(parts.length);
      const block = parts[spot] as string;
      const isBelow = next(2) === 1 && /^(?:##|```|\*\*\*)/.test(block);
      if (!block.startsWith('['))
        parts[spot] = isBelow
          ? `${block}\n[t]: https://t.example`
          : `[t]: https://t.example\n${block}`;
      else parts.push('[t]: https://t.example');
      let markdown = '';
      parts.forEach((part, i) => (markdown += (i ? gap() : '') + part));
      markdown += ['', '\n', '\n\n'][next(3)];
      const one = open(markdown);
      expect(one.markdown).toBe(markdown);

      const before = one.settle();
      const sources = before.places.map(({ from, to }) => markdown.slice(from, to));
      const index = next(one.doc.childCount);
      const node = one.doc.child(index);
      const from = one.doc.children
        .slice(0, index)
        .reduce((sum, { nodeSize }) => sum + nodeSize, 0);
      const fresh = visual
        .parse('Zebra one.\n\n- zebra two\n\n## Zebra three\n\n(zebra)')
        .child(next(4));
      const kind = next(4);
      one.change((tr) => {
        if (kind === 0) return tr.delete(from, from + node.nodeSize);
        if (kind === 1) return tr.insert(from, fresh);
        if (kind === 2) return tr.replaceWith(from, from + node.nodeSize, fresh);
        // A block that someone drags to the start.
        return tr.delete(from, from + node.nodeSize).insert(0, node);
      });
      const near = one.settleNear(before);
      const now = one.settle();
      const about = JSON.stringify({ seed, kind, index, markdown, now: now.markdown });
      expect(now.problem, about).toBeNull();
      // The quick check finds what the one of the whole text finds.
      expect(near.markdown, about).toBe(now.markdown);

      const kept = sources.filter((_, i) => (kind !== 0 && kind !== 2) || i !== index);
      const expected =
        kind === 3 ? [sources[index], ...sources.filter((_, i) => i !== index)] : kept;
      const found = now.places
        .map(({ from, to }) => now.markdown.slice(from, to))
        .filter((text) => !/zebra/i.test(text));
      // Two lists in a row need different signs, so only their signs and spaces can change.
      const words = (all: readonly (string | undefined)[]) =>
        all.map((text) => text?.replace(/^(?: *[-*+] +|\d+[.)] +)/gm, '- ').replace(/\n+/g, '\n'));
      expect(words(found), about).toEqual(words(expected));
      if (kind === 1 || kind === 2) expect(now.markdown.match(/zebra/gi), about).toHaveLength(1);
      // Nothing came twice, and nothing between the blocks went away.
      for (const line of ['[s]: https://s.example', '[t]: https://t.example'])
        expect(now.markdown.split(line), about).toHaveLength(2);

      // Readers see the same as in a text that someone put together by hand.
      const byHand = [...expected];
      if (kind === 1 || kind === 2) byHand.splice(index, 0, visual.writeBlocks([fresh])[0]);
      const plain = `${byHand.join('\n\n<!-- -->\n\n')}\n\n[s]: https://s.example\n[t]: https://t.example\n`;
      expect(render(now.markdown), about).toBe(render(plain));
    }
  }, 120_000);
});
