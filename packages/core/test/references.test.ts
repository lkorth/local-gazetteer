import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/markdown.js';
import {
  addReference,
  changeReference,
  listReferences,
  referenceFields,
  referencePlainText,
  referenceText,
  removeReference,
  useReference,
  webAddress,
} from '../src/references.js';
import type { ReferenceFields } from '../src/references.js';
import { applyEdits, asOneEdit } from '../src/text-edits.js';
import type { Edit } from '../src/text-edits.js';

const render = (markdown: string) =>
  renderMarkdown(markdown, { siteOrigin: 'https://anytown.example' }).html;

const decode = (text: string) =>
  text.replace(/&(?:#x([0-9A-F]+)|amp);/gi, (_, code: string | undefined) =>
    code ? String.fromCodePoint(parseInt(code, 16)) : '&',
  );

/** What readers see of each reference below the text: its words and the addresses of its links. */
function shown(markdown: string) {
  const list = /<section data-footnotes[^]*?<ol>\n([^]*)<\/ol>/.exec(render(markdown))?.[1] ?? '';
  return [...list.matchAll(/<li id="[^"]*">\n([^]*?)\n<\/li>/g)].map(([, item = '']) => {
    const without = item
      .replace(/ ?<a [^>]*data-footnote-backref[^]*?<\/a>/g, '')
      .replace(/<span class="visually-hidden">[^<]*<\/span>/g, '');
    return {
      words: decode(without.replace(/<[^>]*>/g, '')).trim(),
      links: [...without.matchAll(/href="([^"]*)"/g)].map((match) => decode(match[1] ?? '')),
    };
  });
}

/** The numbers of the references in the text, in their order, as readers see them. */
const marks = (markdown: string) =>
  [...render(markdown).matchAll(/data-footnote-ref[^>]*>(\d+)<\/a>/g)].map((m) => Number(m[1]));

const COURIER: ReferenceFields = {
  source: 'Anytown Courier',
  address: 'https://courier.example/tower',
  date: 'July 4, 1987',
};

function applied(text: string, edits: readonly Edit[] | null | undefined): string {
  expect(edits).toBeTruthy();
  const result = applyEdits(text, edits ?? []);
  // One edit does the same, for the undo of the browser.
  if (edits?.length) expect(applyEdits(text, [asOneEdit(text, edits)])).toBe(result);
  return result;
}

const add = (text: string, caret: number | null, fields = COURIER) =>
  applied(text, addReference(text, caret, fields)?.edits);

describe('the Markdown of a reference', () => {
  it.each<[ReferenceFields, string]>([
    [COURIER, '[Anytown Courier](https://courier.example/tower), July 4, 1987.'],
    [
      { source: 'Village council minutes', address: '', date: '1951-04-02' },
      'Village council minutes, 1951-04-02.',
    ],
    [{ source: 'Dot at the library.', address: '', date: '' }, 'Dot at the library.'],
    [
      { source: 'Interview with a resident', address: '', date: 'spring 1951' },
      'Interview with a resident, spring 1951.',
    ],
    [{ source: '', address: 'https://x.example/a', date: '2026' }, '<https://x.example/a>, 2026.'],
  ])('is plain Markdown, and the form reads it back', (fields, text) => {
    expect(referenceText(fields)).toBe(text);
    const read = referenceFields(text);
    expect(read.asWritten).toBeUndefined();
    expect(referenceText(read)).toBe(text);
    expect(read.address).toBe(fields.address);
    expect(read.date).toBe(fields.date);
  });

  it('takes the whole date, also one with a comma', () => {
    expect(referenceFields('Anytown Courier, July 4, 1987.')).toEqual({
      source: 'Anytown Courier',
      address: '',
      date: 'July 4, 1987',
    });
    expect(referenceFields('Floods, fires, 1951.')).toMatchObject({
      source: 'Floods, fires',
      date: '1951',
    });
  });

  it.each([
    'Notes of *a* walk',
    '5*3*2 and 1_000 [sic] <b>bold</b> `code` ~~no~~ &amp; \\ back',
    '1951. A year of floods',
    '12) Items',
    '# 4 in a series',
    '- a dash',
    '> quoted',
    'snake_case_name and _under_',
    'See [[Elm Park]]',
    'A [link](https://x.example) typed out',
    'two\nlines\r\nand\n\n* more',
    'The book (2nd ed.), page 3 | 4',
    'Write to dot@anytown.example',
    'https://x.example/a_b*c~d',
    'Read https://x.example/a?x=1&y=[2] today.',
  ])('shows readers “%s” as typed', (typed) => {
    const oneLine = typed.replace(/\s+/g, ' ');
    for (const address of ['', 'https://x.example/tower']) {
      const text = referenceText({ source: typed, address, date: '' });
      const [item] = shown(`A fact.[^1]\n\n[^1]: ${text}\n`);
      const words = oneLine.replace(/https:\/\/\S*\[2\]/, 'https://x.example/a?x=1&y=%5B2%5D');
      // A wiki link stays a link.
      // The period of the words goes where the address follows them.
      expect(item?.words.replace(/\.?, https:\/\/x\.example\/tower\.$/, '.')).toBe(
        `${words.replace('[[Elm Park]]', address ? '[[Elm Park]]' : 'Elm Park')}${/[.!?]$/.test(words) ? '' : '.'}`,
      );
      if (address) expect(item?.links).toContain(address);
      // And the form shows what was typed.
      const fields = referenceFields(text);
      expect(fields.asWritten).toBeUndefined();
      expect(referenceText(fields)).toBe(text);
    }
  });

  it.each<[string, string]>([
    ['https://x.example/a b (1)', 'https://x.example/a%20b%20%281%29'],
    ['https://x.example/?q=[1]|2', 'https://x.example/?q=%5B1%5D%7C2'],
    ['courier.example/a_*b*_', 'https://courier.example/a_*b*_'],
    ['courier.example/a b', 'https://courier.example/a%20b'],
    ['  https://x.example/very/\n  long  ', 'https://x.example/very/long'],
    ['<https://x.example/a>', 'https://x.example/a'],
    ['[Courier](https://x.example/a)', 'https://x.example/a'],
    ['https://x.example/?a=1&copy;b', 'https://x.example/?a=1&copy;b'],
    ['https://x.example/a\\b`c"', 'https://x.example/a%5Cb%60c%22'],
  ])('links to the address “%s”', (typed, address) => {
    const text = referenceText({ source: 'Courier', address: typed, date: '' });
    const [item] = shown(`A.[^1]\n\n[^1]: ${text}\n`);
    expect(item?.words).toBe('Courier.');
    // The browser reads what the site encodes in the same way.
    expect(decodeURI(item?.links[0] ?? '')).toBe(decodeURI(address));
  });

  it.each([
    'see the library',
    'library',
    'mailto:dot@anytown.example',
    'https://',
    'a b.example',
    'see courier.example/a',
  ])('knows that “%s” is no web address', (typed) => expect(webAddress(typed)).toBeNull());

  it.each([
    '*The Courier*, [page 3](https://x.example "t"), and more',
    '[[Elm Park]] sign',
    'One.\n\nTwo paragraphs.',
    'See <https://x.example/a> and <https://x.example/b>',
    '[A *b*](https://x.example)',
    'Ends with two..',
    '',
  ])('keeps what someone wrote by hand in the first field: “%s”', (text) => {
    const fields = referenceFields(text);
    if (fields.asWritten)
      expect(fields).toEqual({ source: text, address: '', date: '', asWritten: true });
    else expect(referenceText(fields)).toBe(text);
  });

  it('has plain words for the list', () => {
    expect(
      referencePlainText('[The *Courier*](https://x.example), [[areas/old-town|Old Town]] `p. 3`'),
    ).toBe('The Courier (https://x.example), Old Town p. 3');
    expect(referencePlainText('One.  \ntwo\n\n<https://x.example>')).toBe(
      'One. two https://x.example',
    );
  });
});

describe('the list of references', () => {
  const text = [
    'B[^b] then A[^A] and B again[^b]. Missing[^3]. `code[^4]` \\[^5] [^6](/x)',
    '',
    '```',
    '[^7]: no definition in code [^8]',
    '```',
    '',
    '<!-- [^9] -->',
    '',
    '[^a]: The A, with [^nested].',
    '',
    '    Second paragraph of A.',
    '[^b]: The B',
    '  goes on.',
    '[^B]: A second B.',
    '[^unused]: Nobody.',
    '[^nested]: Inside.',
    '',
  ].join('\n');

  it('has the numbers that readers see', () => {
    const list = listReferences(text);
    expect(list.map(({ label, number, marks: m }) => [label, number, m.length])).toEqual([
      ['b', 1, 2],
      ['A', 2, 1],
      ['nested', 3, 1],
      ['3', null, 1],
      ['unused', null, 0],
    ]);
    expect(marks(text)).toEqual([1, 2, 1, 3]);
    expect(shown(text).map(({ words }) => words.split(/\s/)[1])).toEqual(
      ['B', 'A,', undefined].map((w, i) => (i === 2 ? undefined : w)),
    );
    expect(list[0]?.text).toBe('The B\ngoes on.');
    expect(list[0]?.definitions).toHaveLength(2);
    expect(list[1]?.text).toBe('The A, with [^nested].\n\nSecond paragraph of A.');
    expect(list[3]?.text).toBeNull();
  });

  it('is the same with Windows line endings', () => {
    const windows = text.replace(/\n/g, '\r\n');
    const list = listReferences(windows);
    expect(list.map(({ label, number }) => [label, number])).toEqual(
      listReferences(text).map(({ label, number }) => [label, number]),
    );
    expect(list[1]?.text).toBe('The A, with [^nested].\n\nSecond paragraph of A.');
  });
});

describe('adding a reference', () => {
  it('puts the mark at the caret and the line at the end', () => {
    const text = 'The tower is plaid. Nobody knows why.';
    const result = add(text, 'The tower is plaid.'.length);
    expect(result).toBe(
      'The tower is plaid.[^1] Nobody knows why.\n\n[^1]: [Anytown Courier](https://courier.example/tower), July 4, 1987.\n',
    );
    expect(marks(result)).toEqual([1]);
    expect(shown(result)[0]?.words).toBe('Anytown Courier, July 4, 1987.');
  });

  it('takes a label that nothing uses and leaves the others', () => {
    const text = 'A[^1] B[^2x] C[^3].\n\n[^1]: one\n[^2]: unused\n';
    const result = add(text, 1);
    expect(result).toContain('A[^4][^1] ');
    expect(result).toContain('[^2]: unused\n[^4]: [Anytown');
    expect(listReferences(result)[0]?.label).toBe('4');
  });

  it.each<[string, string, string]>([
    ['at the end of the text', 'Words.|', 'Words.[^1]'],
    ['after trailing line breaks', 'Words.\n\n|', 'Words.[^1]'],
    ['on a blank line in the middle', 'One.\n|\nTwo.', 'One.[^1]\n\nTwo.'],
    ['without a caret', 'One.\n\nTwo.', 'Two.[^1]'],
    ['in code', 'Run `a b|c` now.', '`a bc`[^1] now.'],
    ['in a link', 'See [the si|te](https://x.example) now.', '(https://x.example)[^1] now.'],
    ['in a wiki link', 'See [[Elm| Park]] now.', '[[Elm Park]][^1] now.'],
    ['in an address', 'At https://x.exam|ple now.', 'https://x.example [^1]'],
    ['in a block of code', 'Words.\n\n```\nco|de\n```\n', 'Words.[^1]\n\n```\ncode\n```'],
    ['in an HTML comment', 'Words.\n\n<!-- a | b -->', 'Words.[^1]\n\n<!--'],
    ['before the sign of a heading', '|## History', '## [^1]History'],
    ['before the sign of a list', '- a\n-| b', '- [^1]b'],
    ['in a table', '| a| |\n| --- |\n| b |', '| a[^1] |'],
    ['inside another mark', 'A[^|x].\n\n[^x]: X.', 'A[^x][^1].'],
    ['in the references', 'A[^x].\n\n[^x]: X| y.', 'A[^x].[^1]'],
    ['in front matter', '---\ntitle: |x\n---\nBody.', '---\n[^1]Body.'],
    ['in an empty text', '|', '[^1]\n\n[^1]: '],
    ['after a backslash', 'A\\|b.', 'A\\b.[^1]'],
  ])('works %s', (_, marked, expected) => {
    const caret = marked.indexOf('|', marked.startsWith('| a') ? 3 : 0);
    const text = marked.slice(0, caret) + marked.slice(caret + 1);
    const result = add(text, _ === 'without a caret' ? null : caret);
    const readers = marks(result).length;
    expect(result).toContain(expected);
    expect(readers).toBeGreaterThan(0);
    expect(shown(result).at(-1)?.words).toContain('Anytown Courier');
  });

  it.each([
    'See https://x.example/a',
    'See https://x.example/a.',
    '(see www.x.example)',
    'Read **https://x.example**',
  ])('keeps the mark out of the address in “%s”', (text) => {
    const result = add(text, text.length);
    expect(marks(result)).toEqual([1]);
    expect(render(result)).not.toContain('%5B');
    expect(listReferences(result)[0]?.marks).toHaveLength(1);
    expect(listReferences(`${text}[^1]\n\n[^1]: S.`)[0]?.number).toBeNull();
    expect(marks(`${text}[^1]\n\n[^1]: S.`)).toEqual([]);
  });

  it('keeps Windows line endings', () => {
    const result = add('One.\r\n\r\nTwo.\r\n', 4);
    expect(result).toBe(
      'One.[^1]\r\n\r\nTwo.\r\n\r\n[^1]: [Anytown Courier](https://courier.example/tower), July 4, 1987.\r\n',
    );
    expect(marks(result)).toEqual([1]);
  });

  it('gives no edit if the line can’t be at the end', () => {
    expect(addReference('Words.\n\n```\ncode', 3, COURIER)).toBeNull();
    expect(addReference('Words.\n\n<!-- open', 3, COURIER)).toBeNull();
  });

  it('can use a reference again at another place', () => {
    const text = 'One.[^a] Two.\n\n[^a]: A.\n';
    const placed = useReference(text, 'One.[^a] Two.'.length, 'a');
    const result = applied(text, placed?.edits);
    expect(result).toBe('One.[^a] Two.[^a]\n\n[^a]: A.\n');
    expect(marks(result)).toEqual([1, 1]);
    expect(useReference(text, 0, 'nothing')).toBeNull();
  });
});

describe('changing a reference', () => {
  const text = 'A[^1] B[^two].\n\n[^1]: Old.\n\n    More.\n[^two]: *Two*.\n[^1]: Duplicate.\n';

  it('writes the first definition anew and nothing else', () => {
    const result = applied(text, changeReference(text, '1', COURIER));
    expect(result).toBe(
      'A[^1] B[^two].\n\n[^1]: [Anytown Courier](https://courier.example/tower), July 4, 1987.\n[^two]: *Two*.\n[^1]: Duplicate.\n',
    );
  });

  it('keeps the paragraphs of one that was written by hand', () => {
    const fields = {
      source: 'New *words*.\n\nMore.\n- and a list',
      address: '',
      date: '',
      asWritten: true,
    };
    const result = applied(text, changeReference(text, '1', fields));
    expect(result).toContain('[^1]: New *words*.\n\n    More.\n    - and a list\n[^two]');
    expect(listReferences(result)[0]?.text).toBe(fields.source);
  });

  it('writes a definition for a mark that has none', () => {
    const result = applied('A[^9].', changeReference('A[^9].', '9', COURIER));
    expect(shown(result)[0]?.words).toBe('Anytown Courier, July 4, 1987.');
  });

  it('gives no edit for a label that the text lacks, or a place that can’t take it', () => {
    expect(changeReference(text, '7', COURIER)).toBeNull();
    expect(changeReference('A[^9].\n\n```\nopen', '9', COURIER)).toBeNull();
  });
});

describe('removing a reference', () => {
  it.each<[string, string, string]>([
    ['A fact [^1]. More[^1] words.\n\n[^1]: S.\n', '1', 'A fact. More words.\n'],
    ['A[^1] B[^2]\n\n[^1]: S.\n\n    Two.\n[^2]: T.\n', '1', 'A B[^2]\n\n[^2]: T.\n'],
    ['A[^2]\n\n[^1]: S.\n\n[^2]: T.\n[^1]: Twice.\n', '1', 'A[^2]\n\n[^2]: T.\n'],
    ['[^1] Start. A [^1] b.\n\n[^1]: S.', '1', 'Start. A b.\n'],
    ['A[^1] b[^x].\r\n\r\n[^x]: X.\r\n\r\n[^1]: S.\r\n', '1', 'A b[^x].\r\n\r\n[^x]: X.\r\n'],
    ['A[^1] B[^2].\n\n[^2]: Also[^1].\n[^1]: S.\n', '1', 'A B[^2].\n\n[^2]: Also.\n'],
    ['Only a mark[^m].', 'm', 'Only a mark.'],
    ['Text.\n\n[^u]: Unused.\n\nAfter.', 'u', 'Text.\n\nAfter.'],
  ])('takes every mark and line out of %j', (text, label, expected) => {
    expect(applied(text, removeReference(text, label))).toBe(expected);
  });

  it('gives no edit if the rest of the text would change', () => {
    // Without the definition, the indented lines would become a block of code.
    const text = 'A[^1].\n\n[^1]: S.\n\n        code of the reference\n\n    after[^2]\n\n[^2]: T.';
    const edits = removeReference(text, '1');
    if (edits) expect(marks(applied(text, edits))).toEqual([1]);
    expect(removeReference(text, 'no')).toBeNull();
  });

  it('comes back as the same numbers after an add', () => {
    const text = 'One.[^a] Two.\n\n[^a]: A.\n';
    const added = add(text, text.indexOf(' Two.') + 5);
    expect(applied(added, removeReference(added, '1'))).toBe(text);
  });
});

describe('references in texts that need care', () => {
  const NEW: ReferenceFields = { source: 'New', address: '', date: '' };
  const removed = (text: string, label: string) => {
    const edits = removeReference(text, label);
    return edits && applied(text, edits);
  };

  it.each(['courier-1987', 'note_1', 'a:b', '🏛️', 'a\\*b', 'a&amp;b', 'a\\]b'])(
    'handles the label %s and keeps it as written',
    (label) => {
      const text = `A[^${label}] and B[^z].\n\n[^${label}]: One.\n[^z]: Two.\n`;
      expect(removed(text, label)).toBe('A and B[^z].\n\n[^z]: Two.\n');
      expect(applied(text, changeReference(text, label, NEW))).toBe(
        text.replace(': One.', ': New.'),
      );
      expect(useReference(text, 1, label)).toBeTruthy();
      const unused = `Body.\n\n[^${label}]: S.`;
      expect(listReferences(unused)[0]?.label).toBe(label);
      expect(applied(unused, changeReference(unused, label, NEW))).toBe(
        `Body.\n\n[^${label}]: New.`,
      );
    },
  );

  it.each<[string, string | null]>([
    ['[^1]   [^1]. Hello\n\n[^1]: S.', '. Hello\n'],
    ['A[^1].\n\n[^1]: First.\n\n[^1]: Second.', 'A.\n'],
    ['Line 1.\r\nLine 2.\n[^1]: S.', 'Line 1.\r\nLine 2.\n'],
    ['Hello.   \n\n[^1]: S.', 'Hello.   \n'],
    ['First.[^1]\n[^1]: S.\n\n---', 'First.\n\n---'],
    ['[^1] - not a list\n\n[^1]: S.', null],
    ['A[^1].\n\n> [^1]: S.\n> Quote.', null],
    ['A[^1].\n\n- [^1]: S.\n  Item.', null],
  ])('removes from %j without damage', (text, result) => {
    expect(removed(text, '1')).toBe(result);
  });

  it('leaves a definition inside a quote or a list to the text', () => {
    for (const text of ['A[^1].\n\n> [^1]: S.\n> Quote.', 'A[^1].\n\n- [^1]: S.'])
      expect(changeReference(text, '1', NEW)).toBeNull();
  });

  it('puts no mark into a definition, also with the cursor at its end', () => {
    const text = 'A.[^1]\n\n[^1]: Courier.';
    for (const page of [text, `${text}\n`]) {
      expect(add(page, text.length, NEW)).toBe('A.[^1][^2]\n\n[^1]: Courier.\n[^2]: New.\n');
    }
    expect(applied(text, useReference(text, text.length, '1')?.edits)).toBe(
      'A.[^1][^1]\n\n[^1]: Courier.',
    );
    const only = '[^1]: Unused.';
    expect(applied(only, useReference(only, only.length, '1')?.edits)).toBe(
      '[^1]: Unused.\n\n[^1]',
    );
    expect(marks(add(only, only.length, NEW))).toEqual([1]);
  });

  it.each([
    'Use `https://x.example`[^1].',
    '[https://x.example](https://x.example)[^1].',
    '[See www.x.example](https://x.example)[^1].',
    '![Photo https://x.example](/media/1)[^1].',
    '| Site | Note |\n| - | - |\n| https://x.example|Note[^1]|',
  ])('counts the mark after an address that is no bare one in %j', (body) => {
    const text = `${body}\n\n[^1]: S.`;
    expect(listReferences(text)[0]).toMatchObject({ number: 1, marks: [expect.anything()] });
    expect(removed(text, '1')).not.toContain('[^1]');
  });

  it('keeps an address with an entity in it as it is', () => {
    const address = 'https://x.example/?a=1&copy;b';
    for (const fields of [
      { source: 'Courier', address, date: '' },
      { source: '', address, date: 'Jan.' },
    ]) {
      const text = referenceText(fields);
      expect(shown(`A[^1].\n\n[^1]: ${text}`)[0]?.links).toEqual([address]);
      expect(referenceFields(text).asWritten).toBeUndefined();
      expect(referenceFields(text).address).toBe(address);
    }
  });

  it('takes no address with a space in the name of its server', () => {
    expect(webAddress('https://my site.example')).toBeNull();
    expect(webAddress('[Courier](https://x.example/a "Title")')).toBe('https://x.example/a');
  });

  it('stays fast with a long run of spaces in a web address', () => {
    const spaces = '\t'.repeat(2_500);
    expect(webAddress(`[](${spaces}x`)).toBeNull();
    expect(webAddress(`[x](https://x.example/a${spaces}b)`)).toContain('%09b');
    expect(webAddress(`https://x.example/a${'\t'.repeat(40_000)}b`)).toContain('%09b');
  });

  it('stays fast with many addresses in brackets before a second line', () => {
    const text = `<http:!>, ${'a, <http:!>, a, '.repeat(20_000)}\nx`;
    expect(referenceFields(text)).toMatchObject({ source: text, asWritten: true });
  });

  it('stays fast with a text that starts like a block between --- lines and never ends it', () => {
    // One word on many lines, and many on one line.
    for (const lines of ['Hi!\n'.repeat(19), `${'!'.repeat(30_000)}\n`])
      expect(add(`---\n${lines}\nMore.`, 5, NEW)).toContain('[^1]');
  });

  it.each<[string, number, string]>([
    ['- [x] Done\n- b', 0, '- [x] [^1]Done\n- b\n\n[^1]: New.\n'],
    ['- [x] Done\n- b', 3, '- [x] [^1]Done\n- b\n\n[^1]: New.\n'],
    ['A\\|b.\n\nSecond.', 2, 'A\\[^1]|b.'],
    [
      '---\n\nOne.\n\nTwo.\n\n---\n\nThree.',
      9,
      '---\n\nOne.[^1]\n\nTwo.\n\n---\n\nThree.\n\n[^1]: New.\n',
    ],
  ])('places the mark of %j near the cursor', (text, caret, result) => {
    const got = add(text, caret, NEW);
    if (result.includes('\n')) return expect(got).toBe(result);
    // The mark stays in the paragraph that has the cursor.
    expect(got.split('\n\n')[0]).toContain('[^1]');
  });
});
