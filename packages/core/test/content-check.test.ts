import { describe, expect, it } from 'vitest';
import type { ContentCheckOptions, ContentPage, Vocabulary } from '../src/index.js';
import { checkContent, defineConfig } from '../src/index.js';
import { testConfig, testVocabulary } from '../src/testing/index.js';

const page = (slug: string, body = '', frontmatter = 'type: topic'): ContentPage => ({
  slug,
  source: `---\ntitle: Elm Park\n${frontmatter}\n---\n\n${body}\n`,
});
const described = (slug: string, title: string): ContentPage => ({
  slug,
  source: `---\ntitle: ${title}\ntype: description\n---\n\nText.\n`,
});
const areas = [described('areas/old-town', 'Old Town'), described('areas/riverside', 'Riverside')];

/** Checks the pages together with a description page for every area, unless told otherwise. */
const check = (
  pages: readonly ContentPage[],
  options?: ContentCheckOptions,
  { vocabulary = testVocabulary as Vocabulary, config = testConfig, withAreas = true } = {},
) =>
  checkContent([...pages, ...(withAreas ? areas : [])], config, vocabulary, options).map(
    ({ slug, message }) => `${slug}: ${message}`,
  );

const noPage = (slug: string) =>
  `the link to "${slug}" leads to no page: fix the link or add the page`;
const plainText = (slug: string) =>
  `the link to "${slug}" shows as plain text, because the vocabulary has no such entry in use: fix the link or add the entry`;

describe('checkContent: pages', () => {
  it('finds nothing wrong with correct pages', () => {
    expect(
      check([
        page(
          'elm-park',
          'See [[Lucky’s Diner|the diner]] in [[areas/old-town]].[^1]\n\n[^1]: Dot.',
        ),
        page('luckys-diner', 'Near [the park](/elm-park).', 'type: place\ntags: [breakfast]'),
      ]),
    ).toEqual([]);
  });

  it('returns the slug and the message of each problem', () => {
    expect(checkContent([page('edit')], testConfig, { ...testVocabulary, areas: [] })).toEqual([
      { slug: 'edit', message: '"edit" cannot be used as a page name' },
    ]);
  });

  it('gives only the errors of a page that cannot be read, and counts links to it as good', () => {
    expect(
      check([
        page('elm-park', '[[Nowhere]] [^1]', 'type: park\ncolour: green'),
        page('mill', '[[Elm Park]]'),
      ]),
    ).toEqual([
      'elm-park: unknown frontmatter key "colour"',
      expect.stringContaining('elm-park: type must be one of'),
    ]);
  });

  it('reports a description page of something that the vocabulary does not have', () => {
    expect(check([described('types/castle', 'Castle')])).toEqual([
      expect.stringContaining('types/castle: "types/castle" names no area'),
    ]);
  });

  it('reports a slug that two pages have, and still checks both', () => {
    expect(check([page('elm-park'), page('elm-park', '[[Nowhere]]')])).toEqual([
      'elm-park: more than one page has this slug: rename or remove one of them',
      `elm-park: ${noPage('nowhere')}`,
    ]);
  });

  it('reports an area without a description page', () => {
    expect(check([areas[0]!], {}, { withAreas: false })).toEqual([
      'areas/riverside: the area "Riverside" needs a description page',
    ]);
  });

  it('does not miss the description page of an area that cannot be read', () => {
    const broken = { slug: 'areas/riverside', source: 'Riverside' };
    expect(check([areas[0]!, broken], {}, { withAreas: false })).toEqual([
      'areas/riverside: The page must start with a frontmatter block between --- lines',
    ]);
  });

  it('keeps the order of the pages, then the areas, then the wanted pages', () => {
    const pages = [page('mill', '[^2] [[Zoo]] [[Arch]]'), page('elm-park', '[[Zoo]]')];
    const run = () => check(pages, { wantedPages: ['tower', 'barn'] }, { withAreas: false });
    expect(run().map((problem) => problem.split(' ').slice(0, 5).join(' '))).toEqual([
      'mill: the link to "arch"',
      'mill: the link to "zoo"',
      'mill: the footnote [^2] has',
      'elm-park: the link to "zoo"',
      'areas/old-town: the area "Old Town"',
      'areas/riverside: the area "Riverside" needs',
      'tower: no page links to',
      'barn: no page links to',
    ]);
    expect(run()).toEqual(run());
  });
});

describe('checkContent: tags', () => {
  const vocabulary: Vocabulary = {
    ...testVocabulary,
    retired: [
      { kind: 'tag', slug: 'puppies', name: 'puppies', replacement: 'dogs' },
      { kind: 'tag', slug: 'cats', name: 'cats' },
    ],
    unapprovedTags: [{ slug: 'ghosts', name: 'ghosts', status: 'proposed' }],
  };
  const pages = [page('elm-park', '', 'type: topic\ntags: [dogs, puppies, cats, ghosts, new]')];

  it('reports tags that readers would not see, if asked', () => {
    expect(check(pages, { approvedTagsOnly: true }, { vocabulary })).toEqual(
      ['cats', 'ghosts', 'new'].map(
        (tag) =>
          `elm-park: the tag "${tag}" is not approved: add it to the vocabulary or remove it`,
      ),
    );
  });

  it('allows every tag by default', () => {
    expect(check(pages, {}, { vocabulary })).toEqual([]);
  });
});

describe('checkContent: links', () => {
  it('reports each missing page once, in wiki links and in Markdown links', () => {
    const body =
      '[[Old Mill]] [[old mill|again]] [the barn](/barn) [zoo](https://anytown.example/zoo#top)';
    expect(check([page('elm-park', body)])).toEqual([
      `elm-park: ${noPage('barn')}`,
      `elm-park: ${noPage('old-mill')}`,
      `elm-park: ${noPage('zoo')}`,
    ]);
  });

  it('ignores links in code, links to other sites and links to engine pages', () => {
    const body = '`[[Nowhere]]` [a](https://other.example/nowhere) [b](/search?q=elm) [c](/areas)';
    expect(check([page('elm-park', body)])).toEqual([]);
  });

  it('lets a page link to itself', () => {
    expect(check([page('elm-park', '[[Elm Park]] [here](/elm-park)')])).toEqual([]);
  });

  it('accepts entries without a description page, and retired ones with a replacement', () => {
    const vocabulary: Vocabulary = {
      ...testVocabulary,
      retired: [
        { kind: 'place-type', slug: 'green', name: 'Green', replacement: 'park' },
        { kind: 'place-type', slug: 'zoo', name: 'Zoo' },
      ],
    };
    const body = '[[types/park]] [[types/food-and-drink]] [[tags/dogs]] [[types/green]]';
    expect(check([page('elm-park', body)], {}, { vocabulary })).toEqual([]);
    expect(
      check([page('elm-park', '[[types/zoo]] [[areas/nowhere]]')], {}, { vocabulary }),
    ).toEqual([`elm-park: ${plainText('areas/nowhere')}`, `elm-park: ${plainText('types/zoo')}`]);
  });

  it('does not take the page of an unknown entry for the entry', () => {
    const problems = check([
      described('areas/nowhere', 'Nowhere'),
      page('elm-park', '[[areas/nowhere]]'),
    ]);
    expect(problems.at(-1)).toBe(`elm-park: ${plainText('areas/nowhere')}`);
  });

  it('accepts a Markdown link to an area path, but no wiki link, which would look broken', () => {
    const config = defineConfig({ ...testConfig, areaPath: 'wards', formerAreaPaths: ['parts'] });
    expect(check([page('elm-park', '[a](/wards) [b](/parts)')], {}, { config })).toEqual([]);
    expect(check([page('elm-park', '[[Wards]] [[Parts]]')], {}, { config })).toEqual(
      ['parts', 'wards'].map(
        (slug) =>
          `elm-park: the wiki link to "${slug}" looks like a link to a missing page: write it as [text](/wards)`,
      ),
    );
  });
});

describe('checkContent: wanted pages', () => {
  it('allows links to them', () => {
    const pages = [page('elm-park', '[[Old Mill]] [[tags/ghosts]]')];
    expect(check(pages, { wantedPages: ['old-mill', 'tags/ghosts'] })).toEqual([]);
  });

  it('reports one that exists by now', () => {
    const pages = [page('elm-park', '[[Old Mill]] [[tags/dogs]]'), page('old-mill')];
    expect(check(pages, { wantedPages: ['old-mill', 'tags/dogs'] })).toEqual([
      'old-mill: this exists now: remove it from the wanted pages',
      'tags/dogs: this exists now: remove it from the wanted pages',
    ]);
  });

  it('reports one that nothing links to, once', () => {
    expect(check([page('elm-park')], { wantedPages: ['old-mill', 'old-mill'] })).toEqual([
      'old-mill: no page links to this: remove it from the wanted pages',
    ]);
  });

  it('does not say so while a page cannot be read, because that page may have the link', () => {
    const broken = page('elm-park', '[[Old Mill]]', 'type: park');
    expect(check([broken], { wantedPages: ['old-mill'] })).toEqual([
      expect.stringContaining('elm-park: type must be one of'),
    ]);
  });
});

describe('checkContent: footnotes', () => {
  const footnotes = (body: string) =>
    check([page('elm-park', body)]).map((problem) => problem.replace('elm-park: ', ''));
  const undefinedNote = (label: string) =>
    `the footnote [^${label}] has no definition: add a line that starts with [^${label}]:`;
  const unused = (label: string) =>
    `nothing in the text refers to the footnote [^${label}], so it doesn't show: add the reference or remove the definition`;
  const repeated = (label: string) =>
    `the footnote [^${label}] is defined more than once: only the first one shows`;

  it.each([
    ['a definition that two references share', 'A.[^1] B.[^1]\n\n[^1]: Dot.'],
    ['a name in different case', 'A.[^Dot]\n\n[^dot]: Dot.'],
    ['a definition above the reference', '[^1]: Dot.\n\nA.[^1]'],
    ['a definition that another one refers to', 'A.[^1]\n\n[^1]: Dot.[^2]\n\n[^2]: Bob.'],
    ['a reference in the text of a link', '[A[^1]](/elm-park)\n\n[^1]: Dot.'],
    ['a reference in a table and in a heading', '## A[^1]\n\n| B[^1] |\n| - |\n\n[^1]: Dot.'],
    ['brackets in inline code', 'Write `[^1]` for a footnote.'],
    ['brackets in a code block', '```\nA.[^1]\n\n[^1]: Dot.\n```'],
    ['brackets in an indented code block at the start', '    A.[^1]'],
    ['brackets in a code block without an end', 'A.\n\n```\nB.[^1]'],
    ['brackets in an HTML comment', '<!-- A.[^1] -->'],
    ['brackets after a backslash', 'Write \\[^1] or [\\^1] or [^1\\] for a footnote.'],
    ['a link with such a text', '[^1](/elm-park) [^2][park] ![^3](/x.png)\n\n[park]: /elm-park'],
    ['brackets in the address of a link', '[park](/elm-park#[^1])'],
    ['an address with such brackets', 'https://other.example/[^1]'],
    ['brackets with a space', 'A [^ 1] and [^one two] and [^].'],
  ])('accepts %s', (_name, body) => {
    expect(footnotes(body)).toEqual([]);
  });

  it.each([
    ['at the end of a sentence', 'A.[^1]'],
    ['next to an example in code', '`[^1]` A.[^1]'],
    ['next to an escaped one', '\\[^1] A.[^1]'],
    ['in the text of a link', '[A[^1]](/elm-park)'],
    ['after an exclamation mark', 'A![^1]'],
    ['after a link and an address', '[a](/elm-park) https://other.example a@b.example [^1]'],
    ['in a list, a quote and a table', '- A[^1]\n\n> B[^1]\n\n| C[^1] |\n| - |'],
    ['below code at the start', '    code\n\nA.[^1]'],
    ['with a definition only in code', 'A.[^1]\n\n```\n[^1]: Dot.\n```'],
    ['with a definition that lacks its colon', 'A.[^1]\n\n[^1] Dot.'],
  ])('reports a reference without a definition %s, once', (_name, body) => {
    expect(footnotes(body)).toEqual([undefinedNote('1')]);
  });

  it('reports the undefined ones in the order of the text, with the name as written', () => {
    expect(footnotes('A.[^Zoo] B.[^1] C.[^a\\]b] D.[^zoo] E.[^2]\n\n[^1]: Dot.')).toEqual(
      ['Zoo', 'a\\]b', '2'].map(undefinedNote),
    );
  });

  it('reports a reference without a definition inside a definition', () => {
    expect(footnotes('A.[^1]\n\n[^1]: Dot.[^2]')).toEqual([undefinedNote('2')]);
  });

  it('reports a definition that no reader sees', () => {
    expect(footnotes('A.\n\n[^Dot]: Dot.')).toEqual([unused('Dot')]);
    expect(footnotes('`[^1]`\n\n[^1]: Dot.')).toEqual([unused('1')]);
    // They refer to themselves and to each other, but the text refers to neither.
    expect(footnotes('A.\n\n[^1]: Dot.[^1]\n\n[^2]: Bob.[^3]\n\n[^3]: Ann.[^2]')).toEqual(
      ['1', '2', '3'].map(unused),
    );
  });

  it('reports a second definition with the same name', () => {
    expect(footnotes('A.[^a]\n\n[^a]: Dot.\n\n[^A]: Bob.')).toEqual([repeated('A')]);
    expect(footnotes('A.\n\n[^1]: Dot.\n\n[^1]: Bob.')).toEqual([unused('1'), repeated('1')]);
  });
});
