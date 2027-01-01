import { describe, expect, it } from 'vitest';
import type { Photo, PhotoInText } from '../src/index.js';
import {
  isReservedSectionId,
  renderMarkdown,
  sectionId,
  sectionIds,
  sectionInHash,
  splitSection,
} from '../src/index.js';

const origin = 'https://anytown.example';
const render = (markdown: string, options = {}) =>
  renderMarkdown(markdown, { siteOrigin: origin, ...options });
const idsIn = (html: string) => [...html.matchAll(/ id="([^"]*)"/g)].map((match) => match[1]);
/** Words that start with a letter or a digit, with single hyphens between them. */
const SAFE_ID = /^[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:-[\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*$/u;

/** The same numbers on each run, so a failure comes back. */
function numbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

const hrefsIn = (html: string) =>
  [...html.matchAll(/<a[^>]* href="([^"]*)"/g)].map((match) => match[1]);

describe('sectionId', () => {
  it.each([
    ['History', 'history'],
    ['Early  History!', 'early-history'],
    ['The 1920s & ’30s', 'the-1920s-30s'],
    ['Lucky’s Café', 'luckys-cafe'],
    ['История края', 'история-края'],
    ['Мой край', 'мой-край'],
    ['歷史', '歷史'],
    ['역사', '역사'],
    ['תולדות', 'תולדות'],
    ['इतिहास', 'इतिहास'],
    ['Smørrebrød', 'smørrebrød'],
    ['So\u00ADft', 'soft'],
    ['<b onclick="x">Hi</b>', 'b-onclick-x-hi-b'],
    ['🎉', 'section'],
    ['❤️', 'section'],
    ['🏳️‍🌈', 'section'],
    ['\u0301', 'section'],
    ['🏛️ History', 'history'],
    ['History ⚠️', 'history'],
    ['1️⃣ First', '1-first'],
    ["a'\u0301", 'a'],
    ['a\u00AD\u0301', 'a'],
    ['?!', 'section'],
    ['', 'section'],
  ])('makes "%s" the id "%s"', (heading, id) => {
    expect(sectionId(heading)).toBe(id);
  });

  it('keeps away from the ids of the page', () => {
    expect(sectionId('Main')).toBe('section-main');
    expect(sectionId('Top')).toBe('section-top');
    expect(sectionId('Site search')).toBe('section-site-search');
    expect(sectionId('Footnote label')).toBe('section-footnote-label');
    expect(sectionId('user-content-fn-1')).toBe('section-user-content-fn-1');
    expect(sectionId('Site search suggestions 1')).toBe('section-site-search-suggestions-1');
    expect(sectionId('User content')).toBe('section-user-content');
  });

  it('cuts a long heading, and never in the middle of a character', () => {
    expect(sectionId(`${'a'.repeat(99)} b`)).toBe('a'.repeat(99));
    expect(sectionId('𠀀'.repeat(200))).toBe('𠀀'.repeat(100));
  });

  it('gives the same id for an id, with only safe characters, for every character', () => {
    for (let code = 0; code < 0x32000; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      for (const heading of [String.fromCodePoint(code), `a${String.fromCodePoint(code)}b`]) {
        const id = sectionId(heading);
        if (!SAFE_ID.test(id) || sectionId(id) !== id)
          expect.fail(`U+${code.toString(16)} gives "${id}", and that gives "${sectionId(id)}"`);
      }
    }
    for (const long of ['user content '.repeat(20), 'ab '.repeat(80)])
      expect(sectionId(sectionId(long))).toBe(sectionId(long));
  });
});

it('sectionId gives the same id for an id, for many mixes of letters, marks and signs', () => {
  const parts = [
    ...'aZéİßΣςййあがｶﾞ한क्षि१½ﬁ',
    ...["'", '’', '-', ' ', '#', '❤', '🏛', '\uFE0F', '\u20E3', '\u0301', '\u0327', '\u0345'],
    ...['\u00AD', '\u200D', '\u200B', '\u180B', '\u0488', '\u{E0101}', 'main', 'top', 'section'],
  ];
  const next = numbers(39);
  for (let i = 0; i < 20_000; i++) {
    const heading = Array.from({ length: 1 + next(8) }, () => parts[next(parts.length)]).join('');
    const id = sectionId(heading);
    if (!SAFE_ID.test(id) || sectionId(id) !== id)
      expect.fail(`${JSON.stringify(heading)} gives "${id}", and that gives "${sectionId(id)}"`);
  }
});

describe('sectionIds', () => {
  it('numbers headings with the same words', () => {
    expect(sectionIds(['History', 'Food', 'History', 'HISTORY!'])).toEqual([
      'history',
      'food',
      'history-2',
      'history-3',
    ]);
  });

  it('leaves the id of a heading with its own number alone', () => {
    expect(sectionIds(['History', 'History', 'History 2'])).toEqual([
      'history',
      'history-3',
      'history-2',
    ]);
  });

  it('stays unique and short enough for a link with long headings', () => {
    const ids = sectionIds(Array<string>(30).fill('a'.repeat(150)));
    expect(new Set(ids).size).toBe(30);
    for (const id of ids) expect(sectionId(id)).toBe(id);
  });

  it('gives numbers that a link can name', () => {
    for (const heading of ['User content', 'Main', 'Top', 'Site search', '🎉'])
      for (const id of sectionIds([heading, heading, heading])) expect(sectionId(id)).toBe(id);
  });

  it('numbers thousands of long headings that start the same quickly', () => {
    const headings = Array.from(
      { length: 5_000 },
      (_, i) => `${'a'.repeat(98)} ${String.fromCodePoint(0x4e00 + i)}`,
    );
    const start = performance.now();
    const ids = sectionIds([...headings, ...headings]);
    expect(performance.now() - start).toBeLessThan(3_000);
    expect(new Set(ids).size).toBe(10_000);
    for (const id of ids) expect(sectionId(id)).toBe(id);
  });

  it('numbers thousands of equal headings quickly', () => {
    const start = performance.now();
    expect(new Set(sectionIds(Array<string>(20_000).fill('#'))).size).toBe(20_000);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe('splitSection', () => {
  it.each([
    ['Elm Park#History', 'Elm Park', 'History'],
    [' Elm Park# ', 'Elm Park#', undefined],
    ['#History', '', 'History'],
    ['##History', '', 'History'],
    ['areas/old-town#Bars/Pubs', 'areas/old-town', 'Bars/Pubs'],
    ['Engine #9', 'Engine #9', undefined],
    ['Engine #9#Crew', 'Engine #9', 'Crew'],
    ['#1920s', '', '1920s'],
    ['#1st Street', '', '1st Street'],
    ['Engine ##9', 'Engine ##9', undefined],
    ['C# Club', 'C# Club', undefined],
    ['Elm Park #History', 'Elm Park #History', undefined],
  ])('reads "%s"', (target, page, section) => {
    expect(splitSection(target)).toEqual(section === undefined ? { page } : { page, section });
  });
});

it('splitSection reads a long run of signs quickly', () => {
  const start = performance.now();
  const target = `a${'#'.repeat(200_000)}`;
  expect(splitSection(target)).toEqual({ page: target });
  expect(performance.now() - start).toBeLessThan(1_000);
});

it('sectionInHash leaves out what browsers and footnotes use', () => {
  expect(sectionInHash('#%D0%B8')).toBe('и');
  expect(sectionInHash('#100%')).toBe('100%');
  for (const hash of ['', '#', '#top', '#TOP', '#:~:text=oak', '#user-content-fn-1'])
    expect(sectionInHash(hash), hash).toBeNull();
});

describe('the sections of a text', () => {
  it('are all in the HTML, and no other heading is, for many odd texts', () => {
    const id = (n: number) => `${n}`.repeat(32);
    const note = { text: 'Waits.' };
    const photo = {
      id: id(1),
      description: 'Mill',
      caption: '',
      widths: [400, 800],
      width: 800,
      height: 600,
      author: 'Dot',
      license: '',
      sourceUrl: '',
    } as unknown as Photo;
    const file = () => '/media/x.webp';
    const lookups: ((name: string) => PhotoInText | undefined)[] = [
      () => undefined,
      () => ({ kind: 'removed' }),
      () => ({ kind: 'note', note }),
      () => ({ kind: 'photo', photo, file, page: '/media/x' }),
    ];
    const words = [
      ...['History', 'Main', '1920s', '🏛️', '\u200B', '&nbsp;', '<b>x</b>', '`code`', '[^1]'],
      ...['![A mill](https://example.org/a.png)', '![A map](/files/map.png)', '![](/files/x.png)'],
      `![A photo](/media/${id(1)})`,
      `![Main photo](/media/${id(2)})`,
      `![File](/media/${id(1)}-400.webp)`,
      `[![Linked](/media/${id(1)})](/elm-park)`,
      `![Full](${origin}/media/${id(1)})`,
      '![No such](/media/nothing)',
      '[a link](https://example.org)',
      '[[Elm Park#History]]',
    ];
    const starts = ['## ', '### ', '> ## ', '- ## ', '1. # ', '', '- '];
    const next = numbers(7);
    const pick = (list: readonly string[]) => list[next(list.length)] ?? '';
    for (let i = 0; i < 600; i++) {
      const lines = Array.from(
        { length: 1 + next(6) },
        () => pick(starts) + Array.from({ length: next(4) }, () => pick(words)).join(' '),
      );
      const note = `[^1]: Note\n\n    ## ${pick(words)}\n\n    ${pick(words)}`;
      const text = [...lines, note].join('\n\n');
      for (const photo of lookups) {
        const { html, sections } = render(text, { photo, mainPhoto: id(2) });
        const found = [...html.matchAll(/<(?:h[1-6]|section) id="([^"]*)"/g)]
          .map((match) => match[1])
          .filter((name) => name !== 'footnote-label');
        const inNotes = [...html.matchAll(/<section[^>]* id="([^"]*)"/g)].map((match) => match[1]);
        expect(new Set([...found, ...inNotes]), text).toEqual(new Set(sections));
      }
    }
  });

  it('leave out the photos of a heading, because those move out of it', () => {
    const photo = `/media/${'0a'.repeat(16)}`;
    const text = `## ![A photo](${photo})\n\n## History ![A photo](${photo})\n\n## \u200B`;
    const { html, sections } = render(text, { photo: () => ({ kind: 'removed' }) });
    expect(sections).toEqual(['history']);
    expect(html).toContain('<h2 id="history">History </h2>');
  });

  it('have ids from their words, also in a quote, a list and a footnote', () => {
    const { html, sections } = render(
      '# One\n\n> ## Two\n\n- ### Three\n\nA[^1]\n\n[^1]: Note\n\n    ## Four\n\n[^2]: Unused\n\n    ## Five',
    );
    expect(sections).toEqual(['one', 'two', 'three', 'references', 'four']);
    expect(html).toContain('<h3 id="two">Two</h3>');
  });

  it('take the words of code, links, pictures and footnotes as the author wrote them', () => {
    const entry = () => ({ path: '/areas/old-town', name: 'Old Town' });
    const { sections } = render(
      [
        '## The `main` *road* [south](https://example.org)',
        '## ![The mill](https://example.org/mill.png)',
        '## ![A map](/files/map.png)',
        '## [[areas/old-town]] and [[Elm Park|the park]]',
        '## Sources[^1]',
        '## <b id="main">Raw</b> & more',
        '##',
        '[^1]: Note',
      ].join('\n\n'),
      { entry },
    );
    expect(sections).toEqual([
      'the-main-road-south',
      'the-mill',
      'a-map',
      'old-town-and-the-park',
      'sources',
      'raw-more',
      'references',
    ]);
  });

  it('keep their ids when the rest of the text changes', () => {
    const text = '## Food\n\nA.\n\n## History\n\nB.';
    expect(render(`## New\n\n${text}\n\n## Food 2`).sections).toEqual([
      'new',
      'food',
      'history',
      'food-2',
    ]);
  });

  it('never have an id of the page or of a footnote, or one twice', () => {
    const names = [
      'Main',
      'Top',
      'Site search',
      'Footnote label',
      'Map layers label',
      'References',
    ];
    const headings = [
      ...names,
      ...names,
      'user-content-fn-1',
      'user-content-fnref-1',
      'Section main',
    ];
    const text = `${headings.map((name) => `## ${name}`).join('\n\n')}\n\nA[^1] and again[^1]\n\n[^1]: Note`;
    for (const prefixSections of [false, true]) {
      const { html, sections } = render(text, { prefixSections });
      const ids = idsIn(html);
      expect(new Set(ids).size).toBe(ids.length);
      expect(sections.filter(isReservedSectionId)).toEqual([]);
      expect(sections).toHaveLength(headings.length + 1);
      for (const id of ['footnote-label', 'user-content-fn-1', 'user-content-fnref-1'])
        expect(ids.filter((other) => other === id)).toHaveLength(1);
      expect(html).toContain('href="#user-content-fn-1"');
      expect(html).toContain('href="#user-content-fnref-1-2"');
    }
  });

  it('all have a prefix on a page with a form, and so do the links to them', () => {
    const { html, sections, siteLinks } = render(
      '## F body\n\n[a](#f-body) [[#F body]] [b](#nowhere) [c](/elm-park#f-body)',
      { prefixSections: true },
    );
    expect(sections).toEqual(['f-body']);
    expect(idsIn(html)).toEqual(['section-f-body']);
    expect(hrefsIn(html)).toEqual([
      '#section-f-body',
      '#section-f-body',
      '#nowhere',
      '/elm-park#f-body',
    ]);
    expect(siteLinks).toEqual(['#f-body', '#nowhere', '/elm-park#f-body']);
  });
});

describe('a link to a section', () => {
  it('leads to the heading in every form', () => {
    const { html, links, siteLinks } = render(
      '## Early History\n\n[a](#early-history) [b](<#Early History>) [[#Early History]] [[Elm Park#Early History]] [[elm-park#early history!|then]] [c](/elm-park#Early-History) [d](/elm-park/?x=1#early-history)',
    );
    expect(hrefsIn(html)).toEqual([
      '#early-history',
      '#early-history',
      '#early-history',
      '/elm-park#early-history',
      '/elm-park#early-history',
      '/elm-park#early-history',
      '/elm-park/?x=1#early-history',
    ]);
    expect(html).toContain('>Early History</a> <a href="/elm-park');
    expect(html).toContain('>Elm Park: Early History</a>');
    expect(html).toContain('>then</a>');
    expect(links).toEqual(['elm-park']);
    expect(siteLinks).toEqual([
      '#early-history',
      '/elm-park#early-history',
      '/elm-park/#early-history',
    ]);
  });

  it('counts as a link to the page or the entry', () => {
    const entry = (slug: string) =>
      slug === 'areas/old-town' ? { path: '/wards/old-town', name: 'Old Town' } : undefined;
    const { html, links } = render(
      '[[areas/old-town#Food]] [[areas/nowhere#Food]] [[No Page#Food]] [x](/wards/old-town#The Food)',
      { entry, pageExists: () => false },
    );
    expect(links).toEqual(['areas/nowhere', 'areas/old-town', 'no-page']);
    expect(html).toContain('>Old Town: Food</a> areas/nowhere: Food ');
    expect(html).toContain('<a href="/no-page#food" class="wikilink wikilink-missing">');
  });

  it('works in other alphabets', () => {
    const { html, siteLinks } = render('## История\n\n[[#История]] [[Elm Park#История]]');
    expect(hrefsIn(html).map((href) => decodeURIComponent(href ?? ''))).toEqual([
      '#история',
      '/elm-park#история',
    ]);
    expect(siteLinks).toEqual(['#история', '/elm-park#история']);
  });

  it('leads to a heading that starts with a digit', () => {
    const { html, links } = render('## 1920s\n\n## 1871 Fire\n\n[[#1920s]] [[#1871 Fire]]');
    expect(hrefsIn(html)).toEqual(['#1920s', '#1871-fire']);
    expect(links).toEqual([]);
  });

  it('leads to a heading whose words are an id of the page', () => {
    const { html } = render('## Main\n\n[[#Main]] [a](#main) [b](/elm-park#main)');
    expect(hrefsIn(html)).toEqual(['#section-main', '#section-main', '/elm-park#section-main']);
  });

  it.each([
    '#top',
    '#nowhere',
    '#user-content-fn-1',
    '/elm-park#:~:text=Old%20Oak',
    '/elm-park#user-content-fn-1',
    '/account#This-Browser',
    '/admin/vocabulary#areas/old-town',
    '/files/minutes.pdf#page=2',
    'https://example.org/a#The-Part',
  ])('leaves %s as it is', (href) => {
    expect(hrefsIn(render(`## Top\n\n[x](${href})`).html)).toEqual([href]);
  });

  it('leaves a name with a number alone', () => {
    expect(render('[[Engine #9]]').links).toEqual(['engine-9']);
  });
});
