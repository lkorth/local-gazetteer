import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/index.js';

const options = { siteOrigin: 'https://anytown.example' };
const html = (md: string, opts = options) => renderMarkdown(md, opts).html;

describe('renderMarkdown: sanitizing', () => {
  // Each payload must come out with no script execution path.
  it.each([
    ['a script tag', '<script>alert(1)</script>'],
    ['an inline event handler', '<img src="x" onerror="alert(1)">'],
    ['a javascript: link', '[click](javascript:alert(1))'],
    ['an encoded javascript: link', '[click](jav&#x09;ascript:alert(1))'],
    ['a data: link', '[click](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)'],
    ['a javascript: image', '![x](javascript:alert(1))'],
    ['an iframe', '<iframe src="https://evil.example"></iframe>'],
    ['a style tag', '<style>body{display:none}</style>'],
    ['an svg with script', '<svg><script>alert(1)</script></svg>'],
    ['a form', '<form action="https://evil.example"><input name="password"></form>'],
    ['a meta refresh', '<meta http-equiv="refresh" content="0;url=https://evil.example">'],
  ])('neutralizes %s', (_name, payload) => {
    const out = html(payload);
    expect(out).not.toMatch(
      /<script|<iframe|<style|<svg|<form|<input|<meta|onerror|javascript:|data:text/i,
    );
  });

  it('drops raw HTML instead of passing it through', () => {
    expect(html('Hello <b>bold</b> <span class="x">world</span>')).toBe('<p>Hello bold world</p>');
  });

  it('prefixes generated ids once, so they cannot clobber page globals and links still work', () => {
    const out = html('Text[^1]\n\n[^1]: Note');
    expect(out).toContain('href="#user-content-fn-1"');
    expect(out).toContain('id="user-content-fn-1"');
    expect(out).toContain('class="data-footnote-backref"');
    expect(out).not.toContain('user-content-user-content');
  });

  it('removes class names that are not on the allowlist', () => {
    expect(html('[a](/x)')).toBe('<p><a href="/x">a</a></p>');
  });
});

describe('renderMarkdown: Markdown features', () => {
  it('puts each table in a box that scrolls, so a wide one never widens the page', () => {
    const table = '| A |\n| - |\n| 1 |';
    const out = html(`${table}\n\nText.\n\n${table}`);
    expect(out.match(/<div class="table-scroll"[^>]*><table>/g)).toHaveLength(2);
    expect(out.match(/<\/table><\/div>/g)).toHaveLength(2);
  });

  it('lets the keyboard scroll a table and code', () => {
    expect(html('| A |\n| - |')).toContain(
      '<div class="table-scroll" role="group" aria-label="Table" tabindex="0">',
    );
    expect(html('    code')).toBe(
      '<pre role="group" aria-label="Code" tabindex="0"><code>code\n</code></pre>',
    );
  });

  it('keeps the title of the page as the only main heading', () => {
    expect(html('# One\n\n## Two\n\n###### Six\n\nNote[^1]\n\n[^1]: Here')).toMatch(
      /^<h2 id="one">One<\/h2>\n<h3 id="two">Two<\/h3>\n<h6 id="six">Six<\/h6>[^]*<h2[^>]*>References<\/h2>/,
    );
    expect(html('## Two\n\n### Three')).toBe('<h2 id="two">Two</h2>\n<h3 id="three">Three</h3>');
  });

  it('lowers only the main heading if the text does not start with one', () => {
    const levels = (markdown: string) =>
      [...html(markdown).matchAll(/<h(\d)/g)].map((match) => Number(match[1]));
    expect(levels('## Two\n\n# One\n\n### Three')).toEqual([2, 2, 3]);
    expect(levels('> # Quoted\n\n## Two')).toEqual([2, 2]);
    expect(levels('- # Listed\n\n## Two')).toEqual([2, 2]);
    // The list of footnotes has a heading of its own, which stays where it is.
    expect(levels('# One\n\nNote[^1]\n\n[^1]: # Source')).toEqual([2, 2, 2]);
    expect(levels('## Two\n\nNote[^1]\n\n[^1]: # Source')).toEqual([2, 2, 2]);
  });

  it('never skips a heading level that the author did not skip', () => {
    // Three headings in every order, each one in the text or in a quote.
    const headings = [1, 2, 3, 4].flatMap((level) => ['', '> '].map((quote) => ({ level, quote })));
    const skips = (levels: number[]) =>
      levels.filter((level, i) => level > (levels[i - 1] ?? 1) + 1).length;
    for (const a of headings)
      for (const b of headings)
        for (const c of headings) {
          const markdown = [a, b, c]
            .map(({ level, quote }) => `${quote}${'#'.repeat(level)} Heading`)
            .join('\n\nText.\n\n');
          const levels = [...html(markdown).matchAll(/<h(\d)/g)].map((match) => Number(match[1]));
          expect(levels, markdown).not.toContain(1);
          expect(skips(levels), markdown).toBeLessThanOrEqual(skips([a.level, b.level, c.level]));
        }
  });

  it('renders GitHub-flavored tables and strikethrough', () => {
    const out = html('| a | b |\n|---|---|\n| 1 | ~~2~~ |');
    expect(out).toContain('<table>');
    expect(out).toContain('<del>2</del>');
  });

  it('marks external links nofollow ugc noopener and leaves internal links alone', () => {
    const out = html(
      '[out](https://elsewhere.example) [in](https://anytown.example/park) [rel](/park)',
    );
    expect(out).toContain('<a href="https://elsewhere.example" rel="nofollow ugc noopener"');
    expect(out).toContain('<a href="https://anytown.example/park">in</a>');
    expect(out).toContain('<a href="/park">rel</a>');
  });

  it('marks mailto links as external', () => {
    expect(html('<mailto:a@example.com>')).toContain('rel="nofollow ugc noopener"');
  });
});

describe('renderMarkdown: links to other sites', () => {
  const words = '<span class="visually-hidden"> (opens in a new tab)</span></a>';

  it.each([
    ['an inline link', '[out](https://elsewhere.example/a)', 'https://elsewhere.example/a', 'out'],
    ['plain HTTP', '[out](http://elsewhere.example/a)', 'http://elsewhere.example/a', 'out'],
    ['no protocol', '[out](//elsewhere.example/a)', '//elsewhere.example/a', 'out'],
    [
      'a reference',
      '[out][1]\n\n[1]: https://elsewhere.example/a',
      'https://elsewhere.example/a',
      'out',
    ],
    [
      'an address in angle brackets',
      '<https://elsewhere.example/a>',
      'https://elsewhere.example/a',
      'https://elsewhere.example/a',
    ],
    [
      'an address in the text',
      'See www.elsewhere.example/a',
      'http://www.elsewhere.example/a',
      'www.elsewhere.example/a',
    ],
    [
      'an address that only starts like ours',
      '[out](https://anytown.example.elsewhere.example/)',
      'https://anytown.example.elsewhere.example/',
      'out',
    ],
  ])('opens %s in a new tab, and says so', (_name, md, href, text) => {
    expect(html(md)).toContain(
      `<a href="${href}" rel="nofollow ugc noopener" class="external-link" target="_blank">${text}${words}`,
    );
  });

  it('does the same in a footnote, but not for the links to the footnote and back', () => {
    const out = html('Fact.[^1]\n\n[^1]: [Source](https://elsewhere.example/).');
    expect(out).toContain(`target="_blank">Source${words}`);
    expect(out.match(/target=/g)).toHaveLength(1);
  });

  it.each([
    ['a path', '[in](/park)'],
    ['a full URL on this site', '[in](https://anytown.example/park)'],
    ['this site without the protocol', '[in](//anytown.example/park)'],
    ['a section', '[in](#hours)'],
    ['a wiki link', '[[Park]]'],
    ['an email address', '<mailto:a@elsewhere.example>'],
    ['a protocol that is not allowed', '[in](tel:5550100)'],
  ])('leaves %s in the same tab', (_name, md) => {
    const out = html(md);
    expect(out).toContain('<a');
    expect(out).not.toMatch(/target=|external-link|new tab/);
  });

  it('never takes a target from the author', () => {
    const out = html(
      '<a href="/park" target="_blank" class="external-link">in</a> <a href="https://elsewhere.example" target="_top">out</a>',
    );
    expect(out).toBe('<p>in out</p>');
  });
});

describe('renderMarkdown: wiki links', () => {
  it('turns [[Title]] and [[Title|label]] into links and reports them', () => {
    const result = renderMarkdown(
      "See [[Lucky's Diner]] and [[Main Street Park|the park]].",
      options,
    );
    expect(result.html).toBe(
      '<p>See <a href="/luckys-diner" class="wikilink">Lucky\'s Diner</a> and ' +
        '<a href="/main-street-park" class="wikilink">the park</a>.</p>',
    );
    expect(result.links).toEqual(['luckys-diner', 'main-street-park']);
  });

  it('styles links to missing pages as red links', () => {
    const result = renderMarkdown('[[Nowhere]]', { ...options, pageExists: () => false });
    expect(result.html).toContain('class="wikilink wikilink-missing"');
    expect(result.links).toEqual(['nowhere']);
  });

  it('leaves wiki link syntax alone inside code and existing links', () => {
    const result = renderMarkdown('`[[Code]]`\n\n```\n[[Block]]\n```\n\n[[[x]]](/y)', options);
    expect(result.html).not.toContain('wikilink');
    expect(result.links).toEqual(['y']);
  });

  it('ignores wiki links whose target cannot become a valid page slug', () => {
    const result = renderMarkdown('[[!!!]] [[Search]]', options);
    expect(result.links).toEqual([]);
    expect(result.html).toBe('<p>[[!!!]] [[Search]]</p>');
  });

  it('collects internal Markdown links but not external or reserved ones', () => {
    const result = renderMarkdown(
      '[a](/park) [b](/park/) [c](/api) [d](https://x.example/park) [e](/types/park)',
      options,
    );
    expect(result.links).toEqual(['park']);
  });

  it('keeps the text around several wiki links in one paragraph', () => {
    expect(html('a [[B]] c [[D]] e')).toBe(
      '<p>a <a href="/b" class="wikilink">B</a> c <a href="/d" class="wikilink">D</a> e</p>',
    );
  });
});

describe('renderMarkdown: wiki links to entries', () => {
  const entries: Record<string, { path: string; name: string }> = {
    'areas/old-town': { path: '/neighborhoods/old-town', name: 'Old Town' },
    'types/cafe': { path: '/types/cafe', name: 'Café' },
  };
  const render = (markdown: string) =>
    renderMarkdown(markdown, { siteOrigin: options.siteOrigin, entry: (slug) => entries[slug] });

  it("leads to the entry's real path, with its name as the text", () => {
    const { html, links } = render('In [[areas/old-town]] and [[Types/Cafe|coffee]].');
    expect(html).toContain('<a href="/neighborhoods/old-town" class="wikilink">Old Town</a>');
    expect(html).toContain('<a href="/types/cafe" class="wikilink">coffee</a>');
    expect(links).toEqual(['areas/old-town', 'types/cafe']);
  });

  it('leaves the text of a link to an unknown entry, with no link', () => {
    // The links are recorded, so the page renders again when such an entry is added.
    const { html, links } = render('See [[areas/nowhere]] and [[types/nowhere|that]].');
    expect(html).toBe('<p>See areas/nowhere and that.</p>');
    expect(links).toEqual(['areas/nowhere', 'types/nowhere']);
  });

  it('never shortens a target with a second slash to an entry', () => {
    const { html, links } = render('[[areas/old/town]]');
    expect(html).not.toContain('Old Town');
    expect(links).not.toContain('areas/old-town');
  });

  it('treats a target with any other prefix as an ordinary page name', () => {
    const { html } = render('[[topics/farm]]');
    expect(html).toContain('<a href="/topics-farm" class="wikilink">topics/farm</a>');
  });

  it('renders the text with no lookup, as the search index does', () => {
    expect(renderMarkdown('[[areas/old-town]]', { siteOrigin: options.siteOrigin }).html).toBe(
      '<p>areas/old-town</p>',
    );
  });
});

describe('renderMarkdown: internal link collection', () => {
  const links = (md: string) => renderMarkdown(md, options).links;

  it.each([
    ['an inline link', '[a](/elm-park)'],
    ['a link with a trailing slash', '[a](/elm-park/)'],
    ['a reference-style link', '[a][1]\n\n[1]: /elm-park'],
    ['a link to a section', '[a](/elm-park#hours)'],
    ['a link with a query', '[a](/elm-park?x=1)'],
    ['a full URL on this site', '[a](https://anytown.example/elm-park)'],
    ['an autolink on this site', '<https://anytown.example/elm-park>'],
    ['a wiki link', '[[Elm Park]]'],
  ])('records %s', (_name, md) => {
    expect(links(md)).toEqual(['elm-park']);
  });

  it.each([
    ['another site', '[a](https://elsewhere.example/elm-park)'],
    ['a reserved path', '[a](/recent)'],
    ['a nested path', '[a](/areas/old-town)'],
    ['a fragment on the same page', '[a](#hours)'],
  ])('ignores a link to %s', (_name, md) => {
    expect(links(md)).toEqual([]);
  });

  it('falls back to the target when a wiki link label is blank', () => {
    expect(html('[[Elm Park|   ]]')).toBe(
      '<p><a href="/elm-park" class="wikilink">Elm Park</a></p>',
    );
  });
});

describe('renderMarkdown: images', () => {
  it('replaces an image from another site with its alt text', () => {
    expect(html('![The statue](https://tracker.example/pixel.png)')).toBe('<p>The statue</p>');
  });

  it('drops an image from another site that has no alt text', () => {
    expect(html('a ![](https://tracker.example/pixel.png) b')).toBe('<p>a  b</p>');
  });

  it('keeps an image on this site', () => {
    expect(html('![Statue](/assets/statue.jpg)')).toBe(
      '<p><img src="/assets/statue.jpg" alt="Statue"></p>',
    );
  });

  it('removes a reference-style image from another site', () => {
    expect(html('![Statue][s]\n\n[s]: https://tracker.example/s.png')).toBe('<p>Statue</p>');
  });
});

describe('renderMarkdown: whether the text shows anything', () => {
  const hasText = (md: string) => renderMarkdown(md, options).hasText;

  it.each([
    ['nothing', ''],
    ['whitespace', ' \n\t\n\u00a0\n&nbsp;\n'],
    ['a comment', '<!-- Needs a text. -->'],
    ['raw HTML', '<div class="box"></div>\n\n<script>alert(1)</script>'],
    ['the definition of a footnote that nothing refers to', '[^1]: The Courier, May 1951.'],
    ['the definition of a link', '[mill]: /mill'],
    ['a link with no words', '[](/mill)'],
    // It has words for screen readers, which say that it opens in a new tab.
    ['a link to another site with no words', '[](https://other.example/)'],
    ['an image from another site with no description', '![](https://other.example/a.png)'],
    ['a table with empty cells', '| | |\n| - | - |\n| | |'],
    ['a heading with no words', '#'],
    ['a line', '---'],
  ])('is false for %s', (_name, markdown) => {
    expect(hasText(markdown)).toBe(false);
  });

  it.each([
    ['a word', 'Closed.'],
    ['a word after a comment', '<!-- Note -->\n\nClosed.'],
    ['words in raw HTML', 'Built <b>1868</b>'],
    ['an image', '![](/assets/mill.jpg)'],
    [
      'an image from another site, which leaves its description',
      '![Mill](https://o.example/a.png)',
    ],
    ['a table', '| Year |\n| - |\n| 1868 |'],
    ['code', '    1868'],
    ['a wiki link', '[[Elm Park]]'],
    ['a footnote that the text refers to', '[^1]\n\n[^1]: The Courier, May 1951.'],
  ])('is true for %s', (_name, markdown) => {
    expect(hasText(markdown)).toBe(true);
  });
});
