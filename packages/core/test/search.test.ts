import { describe, expect, it } from 'vitest';
import {
  isSimilarTitle,
  MAX_SEARCH_QUERY_LENGTH,
  MAX_SEARCH_TERMS,
  normalizeSearchQuery,
  plainText,
  searchMatchExpression,
  splitSnippet,
  titleMatchExpression,
} from '../src/index.js';

describe('plainText', () => {
  it('gives a link to an entry the words of its slug, or its label', () => {
    expect(plainText('In [[areas/old-town]], near [[types/cafe|the coffee shop]].')).toBe(
      'In old town, near the coffee shop.',
    );
  });

  it('keeps the words readers see and drops Markdown syntax', () => {
    const text = plainText(`# Lucky's Diner

Pancakes **since** _forever_. Next to [[Elm Park]] and [the mill](https://mill.example/a).

- Cash only
- \`Open\` early

| Day | Hours |
| --- | ----- |
| Mon | 6-2   |

![A red booth](/media/booth.jpg) <b>raw</b>

\`\`\`
code block
\`\`\`

Footnote.[^1]

[^1]: Since 1952.
`);
    expect(text).toBe(
      "Lucky's Diner Pancakes since forever. Next to Elm Park and the mill. Cash only Open early Day Hours Mon 6-2 A red booth raw code block Footnote. Since 1952.",
    );
  });

  it('uses the label of a wiki link and keeps blocks apart', () => {
    expect(plainText('See [[elm-park|the park]].\n\nNext')).toBe('See the park. Next');
  });

  it('keeps the words on both sides of a line break apart', () => {
    expect(plainText('12 Elm St  \nAnytown\n\nOpen\\\nDaily')).toBe('12 Elm St Anytown Open Daily');
  });

  it('removes the characters that mark matches in snippets', () => {
    expect(plainText('a\uE000b\uE001c')).toBe('abc');
  });
});

describe('normalizeSearchQuery', () => {
  it('trims, joins lines and limits the length', () => {
    expect(normalizeSearchQuery('  pancakes \n\t diner ')).toBe('pancakes diner');
    expect(normalizeSearchQuery(null)).toBe('');
    expect(normalizeSearchQuery('x'.repeat(500))).toHaveLength(MAX_SEARCH_QUERY_LENGTH);
  });
});

describe('searchMatchExpression', () => {
  it('quotes every word as a prefix term', () => {
    expect(searchMatchExpression("Lucky's Diner Route 9")).toBe(
      '"lucky"* "s" "diner"* "route"* "9"',
    );
    expect(searchMatchExpression('café 1952')).toBe('"café"* "1952"*');
  });

  it('matches a word of one character whole, because its prefix matches too many words', () => {
    expect(searchMatchExpression('a b')).toBe('"a" "b"');
  });

  it('keeps combining marks inside their word', () => {
    // "résumé" typed with separate accents, as some keyboards send it.
    expect(searchMatchExpression('re\u0301sume\u0301')).toBe('"re\u0301sume\u0301"*');
    expect(searchMatchExpression('नमस्ते')).toBe('"नमस्ते"*');
    // Lower case turns "İ" into "i" and a combining dot.
    expect(searchMatchExpression('İstanbul'.toLowerCase())).toBe('"i\u0307stanbul"*');
    // A mark with no letter before it is not a word.
    expect(searchMatchExpression('\u0301')).toBeNull();
  });

  it('turns FTS5 syntax into plain words', () => {
    expect(searchMatchExpression('title:xx OR "yy" NEAR(zz) -ww ^vv*')).toBe(
      '"title"* "xx"* "or"* "yy"* "near"* "zz"* "ww"* "vv"*',
    );
  });

  it('drops repeated words and limits the number of words', () => {
    expect(searchMatchExpression('ab AB ab cd')).toBe('"ab"* "cd"*');
    const many = Array.from({ length: 20 }, (_, i) => `w${i}`).join(' ');
    expect(searchMatchExpression(many)?.split(' ')).toHaveLength(MAX_SEARCH_TERMS);
  });

  it('returns null for a query without words', () => {
    expect(searchMatchExpression('')).toBeNull();
    expect(searchMatchExpression(' "* -- ')).toBeNull();
  });
});

describe('titleMatchExpression', () => {
  it('looks for any of the words, in titles only', () => {
    expect(titleMatchExpression('The Mill')).toBe('title : ("the"* OR "mill"*)');
    expect(titleMatchExpression('body:x) NEAR "y"')).toBe('title : ("body"* OR "near"*)');
  });

  it('looks for the shorter forms that `isSimilarTitle` accepts', () => {
    expect(titleMatchExpression('Luckys')).toBe('title : ("luckys"* OR "luck" OR "lucky")');
  });

  it('returns null for a title without words', () => {
    for (const title of ['', '?!', 'A 1', 'e\u0301'])
      expect(titleMatchExpression(title)).toBeNull();
  });
});

describe('isSimilarTitle', () => {
  it.each([
    ['Elm Park', 'Elm Street Park'],
    ['The Blue Heron', 'Blue Heron Bakery'],
    ['Luckys', "Lucky's Diner"],
    ['cafe olé', 'Café Ole'],
    ['Water Towers', 'The Old Water Tower'],
    ['Пекарня', 'пекарня на углу'],
  ])('%j and %j can name the same thing', (a, b) => {
    expect(isSimilarTitle(a, b)).toBe(true);
    expect(isSimilarTitle(b, a)).toBe(true);
  });

  it.each([
    ['Elm Street', 'Oak Street'],
    ['The Library', 'The Mill'],
    ['Car Wash', 'Carpenter Wash House'],
    ['?!', '?!'],
    ['', 'Elm Park'],
  ])('%j and %j cannot', (a, b) => {
    expect(isSimilarTitle(a, b)).toBe(false);
    expect(isSimilarTitle(b, a)).toBe(false);
  });
});

describe('splitSnippet', () => {
  it('splits a snippet at its marks', () => {
    expect(splitSnippet('…the \uE000pancakes\uE001 are \uE000good\uE001')).toEqual([
      { text: '…the ', marked: false },
      { text: 'pancakes', marked: true },
      { text: ' are ', marked: false },
      { text: 'good', marked: true },
    ]);
    expect(splitSnippet('')).toEqual([]);
  });
});
