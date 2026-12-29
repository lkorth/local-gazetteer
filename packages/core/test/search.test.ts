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

![A red booth](/assets/booth.jpg) <b>raw</b>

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

describe('searchMatchExpression with a full address', () => {
  const shared = ['Anytown', 'XX', '00000'];
  const inAddress = (all: string, left: string) => `(${all}) OR (address : (${left}))`;
  /** The words that have to be in the address, or null if the expression has no such part. */
  const left = (query: string, parts = shared, typing = false) =>
    /OR \(address : \((.*)\)\)$/
      .exec(searchMatchExpression(query, parts, { typing }) ?? '')?.[1]
      ?.replace(/["*]/g, '') ?? null;

  it('also looks for the words before the shared parts, in the address only', () => {
    expect(searchMatchExpression('112 Hill Street, Anytown', shared)).toBe(
      inAddress('"112"* "hill"* "street"* "anytown"*', '"112"* "hill"* "street"*'),
    );
  });

  it.each([
    '112 Hill Street, Anytown, XX 00000',
    '112 HILL STREET ANYTOWN xx 00000',
    '112 Hill Street, Anytown XX',
    '112 Hill Street, 00000 Anytown',
    '112 Hill Street, 00000',
    ' 112  Hill Street , Anytown. ',
  ])('takes the shared parts away from the end of %j', (query) => {
    expect(left(query)).toBe('112 hill street');
  });

  it('changes nothing without a shared part at the end, or without other words', () => {
    for (const query of ['Hill Street', 'Anytown library', 'Anytown', 'anytown, XX 00000', 'xx'])
      expect(searchMatchExpression(query, shared), query).toBe(searchMatchExpression(query));
    expect(searchMatchExpression(' ,, ', shared)).toBeNull();
    expect(left('112 Hill Street, Anytow')).toBeNull();
    expect(left('112 Hill Street, Anytowner')).toBeNull();
  });

  it('takes each part away once, so a street can have the name of the locality', () => {
    expect(left('12 Anytown Road, Anytown')).toBe('12 anytown road');
    expect(left('12 Anytown, Anytown XX')).toBe('12 anytown');
  });

  it('compares without accents, however they are typed', () => {
    for (const query of [
      '5 Rue Haute, Othérville',
      '5 rue haute otherville',
      '5 Rue Haute, Othe\u0301rville',
    ])
      expect(left(query, ['Othérville']), query).toBe('5 rue haute');
    expect(left('5 Rue Haute, Othérville', ['Otherville'])).toBe('5 rue haute');
  });

  it('takes a part of several words away only as a whole', () => {
    const parts = ["Upper Miller's Ford", 'New Province', 'XX0 0XX'];
    expect(left("3 Ford Road, Upper Miller's Ford, New Province XX0 0XX", parts)).toBe(
      '3 ford road',
    );
    expect(left('3 Hill Road, Ford', parts)).toBeNull();
    expect(left('3 Hill Road, Province', parts)).toBeNull();
  });

  it('handles a part that is the end or the whole of another one', () => {
    for (const parts of [
      ['Anytown', 'Old Anytown'],
      ['Old Anytown', 'Anytown'],
    ])
      expect(left('1 Elm Road, Anytown, Old Anytown', parts)).toBe('1 elm road');
    expect(left('1 Elm Road, Anytown, Anytown', ['Anytown', 'Anytown'])).toBe('1 elm road');
  });

  it('works with a locality only', () => {
    expect(left('112 Hill Street, Anytown', ['Anytown'])).toBe('112 hill street');
    expect(left('112 Hill Street, Anytown, XX', ['Anytown'])).toBeNull();
  });

  it('takes the parts away before it drops repeated words and limits their number', () => {
    expect(left('1 a b c d e f g h, Anytown')).toBe('1 a b c d e f g');
    expect(left('1 Hill Hill Road, Anytown')).toBe('1 hill road');
  });

  it('leaves no FTS5 syntax from the query or the configuration', () => {
    const query = 'title:xx) OR "yy" NEAR(zz) -ww ^vv*, Anytown")) OR body : (XX';
    expect(searchMatchExpression(query, shared)).toBe(
      inAddress(
        '"title"* "xx"* "or"* "yy"* "near"* "zz"* "ww"* "vv"*',
        '"title"* "xx"* "or"* "yy"* "near"* "zz"* "ww"* "vv"*',
      ),
    );
    expect(searchMatchExpression('hill"*) any"town', ['any" OR (town'])).toBe(
      '"hill"* "any"* "town"*',
    );
    expect(searchMatchExpression('hill"*) any"town', ['any") (town'])).toBe(
      inAddress('"hill"* "any"* "town"*', '"hill"*'),
    );
  });

  it('accepts an unfinished last word only while someone types', () => {
    const query = '112 hill street, anytown, xx 00000';
    for (let end = query.indexOf('anytown') + 1; end <= query.length; end++)
      expect(left(query.slice(0, end), shared, true), query.slice(0, end)).toBe('112 hill street');
    expect(left('112 hill street, anyt')).toBeNull();
    // Only the last word can be unfinished.
    expect(left('112 hill street, anyt xx', shared, true)).toBe('112 hill street anyt');
    expect(left('112 hill street, upper mil', ["Upper Miller's Ford"], true)).toBe(
      '112 hill street',
    );
    expect(left('112 hill street, miller', ["Upper Miller's Ford"], true)).toBeNull();
    expect(searchMatchExpression('anyt', shared, { typing: true })).toBe('"anyt"*');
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
