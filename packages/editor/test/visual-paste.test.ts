// @vitest-environment happy-dom
import type { Node } from '@milkdown/prose/model';
import { Slice } from '@milkdown/prose/model';
import { beforeAll, describe, expect, it } from 'vitest';
import { fitReferences, withWords } from '../src/visual/clipboard.js';
import { cleanHtml } from '../src/visual/paste.js';
import { ownPhoto } from '../src/visual/photo-view.js';
import { visualText } from '../src/visual/testing.js';

const clean = (html: string) => cleanHtml(html, ownPhoto);

describe('pasted HTML', () => {
  it('keeps nothing that runs, loads or sends', () => {
    const html = clean(
      '<p onclick="x()">a<script>x()</script><iframe src="https://x.example"></iframe><svg><script>x()</script></svg><img src="https://x.example/a.png"><img src="data:image/png;base64,AA"></p><form action="/x"><input name="a"></form><style>p{}</style>',
    );
    expect(html).not.toMatch(/script|iframe|svg|img|form|input|style/);
    expect(html).toContain('a');
  });

  it('keeps a photo of this site', () => {
    const photo = '/media/8ba9f0c179bec1d819657d1385e4865e';
    expect(clean(`<img src="${photo}" alt="The mill">`)).toContain(photo);
  });

  it('keeps links that lead somewhere, and the words of the others', () => {
    expect(
      clean(
        '<p><a href="https://x.example/">one</a> <a href="/path">two</a> <a href="#top">three</a> <a href="javascript:x()">four</a> <a href="mailto:a@b.example">five</a></p>',
      ),
    ).toBe(
      '<p><a href="https://x.example/">one</a> two three four <a href="mailto:a@b.example">five</a></p>',
    );
  });

  it('reads the styles of Google Docs', () => {
    const html = clean(
      '<b style="font-weight:normal;" id="docs-internal-guid-1"><p><span style="font-size:11pt;font-weight:700;">bold</span><span style="font-weight:400;font-style:italic"> slanted</span><span style="text-decoration:line-through"> gone</span></p></b>',
    );
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em> slanted</em>');
    expect(html).toContain('<del> gone</del>');
    expect(html).not.toContain('<b');
  });

  it('makes a second heading of a first one, without bold in it', () => {
    expect(clean('<h1><span style="font-weight:700">Title</span></h1>')).toBe(
      '<h2><span>Title</span></h2>',
    );
  });

  it('makes lists of the paragraphs of Word', () => {
    const line = (level: number, sign: string, words: string) =>
      `<p class="MsoListParagraph" style="text-indent:-.25in;mso-list:l0 level${level} lfo1"><span style="mso-list:Ignore">${sign}<span>&nbsp;&nbsp;</span></span>${words}</p>`;
    expect(
      clean(
        `${line(1, '·', 'one')}\n${line(2, 'o', 'inner')}\n${line(1, '·', 'two')}<p>Words</p>${line(1, '1.', 'first')}`,
      ).replace(/\n/g, ''),
    ).toBe(
      '<ul><li>one<ul><li>inner</li></ul></li><li>two</li></ul><p>Words</p><ol><li>first</li></ol>',
    );
  });

  it('makes a table that Markdown can hold', () => {
    const html = clean(
      '<table><caption>Hours</caption><tr><td rowspan="2"><p>a</p><p>b</p></td><td colspan="2">wide</td></tr><tr><td>1</td><td><table><tr><td>in</td></tr></table></td></tr></table>',
    );
    const { body } = new DOMParser().parseFromString(html, 'text/html');
    expect(body.querySelector('p')?.textContent).toBe('Hours');
    const rows = [...body.querySelectorAll('tr')].map((row) =>
      [...row.children].map(
        (cell) => `${cell.tagName} ${cell.textContent?.trim().replace(/\s+/g, ' ')}`,
      ),
    );
    expect(rows).toEqual([
      ['TH a b', 'TH wide', 'TH '],
      ['TD ', 'TD 1', 'TD in'],
    ]);
  });

  it('unpacks a table of one column, and gives a single row another one', () => {
    expect(clean('<table><tr><td><p>box</p></td></tr></table>')).toBe('<div><p>box</p></div>');
    expect(clean('<table><tr><td>a</td><td>b</td></tr></table>').match(/<tr>/g)).toHaveLength(2);
  });

  it('isn’t stopped by a table with a huge number in it', () => {
    const html = clean('<table><tr><td colspan="1000000000">a</td><td>b</td></tr></table>');
    expect(html.length).toBeLessThan(5000);
  });
});

describe('pasted HTML from a page with an editor of the same kind', () => {
  it('is cleaned like any other', () => {
    const html = clean(
      '<div data-pm-slice="1 1 []"><h1>T</h1><a href="//elsewhere.example">x</a> <a href="/y">y</a><table><tr><td colspan="2">a</td></tr><tr><td>b</td><td>c</td></tr></table></div>',
    );
    expect(html).toContain('<h2>T</h2>x y');
    expect(html).not.toMatch(/href|colspan|data-pm-slice/);
  });
});

describe('pasted pictures', () => {
  const ID = '8ba9f0c179bec1d819657d1385e4865e';
  it('are the photo itself if they come from a page of this site', () => {
    for (const address of [`/media/${ID}-640.jpg`, `${window.location.origin}/media/${ID}`])
      expect(
        clean(
          `<figure><picture><source srcset="/media/${ID}-640.webp"><img src="${address}" alt="Mill"></picture></figure>`,
        ),
      ).toBe(`<figure><img src="/media/${ID}" alt="Mill"></figure>`);
    expect(clean(`<img src="https://elsewhere.example/media/${ID}">`)).toBe('');
  });
});

it('keeps the lines of a table with one column apart, and the cells of an inner table', () => {
  expect(clean('<table><tr><td>Row 1</td></tr><tr><td>Row <b>2</b></td></tr></table>')).toBe(
    '<p>Row 1</p><p>Row <b>2</b></p>',
  );
  expect(
    clean(
      '<table><tr><td>a</td><td><table><tr><td>Mon</td><td>9-5</td></tr></table></td></tr></table>',
    ),
  ).toContain('Mon 9-5');
});

it('keeps a numbered list of Word apart from the one with bullets above it', () => {
  const line = (sign: string, words: string) =>
    `<p style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">${sign}</span>${words}</p>`;
  expect(clean(line('·', 'one') + line('1.', 'first') + line('2.', 'second'))).toBe(
    '<ul><li>one</li></ul><ol><li>first</li><li>second</li></ol>',
  );
});

describe('references on the clipboard', () => {
  let visual: Awaited<ReturnType<typeof visualText>>;
  beforeAll(async () => {
    visual = await visualText();
  });
  const copy = (markdown: string, blocks?: number) => {
    const doc = visual.parse(markdown);
    const content = blocks === undefined ? doc.content : doc.content.cut(0, sizeOf(doc, blocks));
    return withWords(new Slice(content, 0, 0), doc);
  };
  const sizeOf = (doc: Node, blocks: number) =>
    doc.children.slice(0, blocks).reduce((sum, { nodeSize }) => sum + nodeSize, 0);
  const paste = (slice: Slice, into: string) => {
    const { slice: fitted, lost } = fitReferences(slice, visual.parse(into));
    return { text: visual.writeBlocks(fitted.content.content).join('\n\n'), lost };
  };
  const PAGE = 'A fact.[^1]\n\n[^1]: The Courier.\n';

  it('keeps a mark whose reference is the same here', () => {
    expect(paste(copy(PAGE, 1), PAGE)).toEqual({ text: 'A fact.[^1]', lost: 0 });
  });

  it('finds the same source under another label', () => {
    expect(paste(copy(PAGE, 1), 'x[^7]\n\n[^7]: The Courier.\n')).toEqual({
      text: 'A fact.[^7]',
      lost: 0,
    });
  });

  it('takes a mark away that would name another source', () => {
    expect(paste(copy(PAGE, 1), 'x[^1]\n\n[^1]: A sign.\n')).toEqual({ text: 'A fact.', lost: 1 });
    expect(paste(copy(PAGE, 1), 'x\n')).toEqual({ text: 'A fact.', lost: 1 });
  });

  it('brings the reference along, under a free label if it needs one', () => {
    expect(paste(copy(PAGE), 'x\n')).toEqual({ text: PAGE.trim(), lost: 0 });
    expect(paste(copy(PAGE), 'x[^1]\n\n[^1]: A sign.\n').text).toBe(
      'A fact.[^2]\n\n[^2]: The Courier.',
    );
    expect(paste(copy(PAGE), PAGE).text).toBe('A fact.[^1]');
  });

  it('leaves a mark alone that waits for its source', () => {
    expect(paste(copy(PAGE), 'Claim.[^1]\n').text).toBe('A fact.[^2]\n\n[^2]: The Courier.');
    expect(paste(copy(PAGE), 'Claim.[^2] x[^1]\n\n[^1]: A sign.\n').text).toBe(
      'A fact.[^3]\n\n[^3]: The Courier.',
    );
    // A source without a mark is the one that the page waits for.
    const source = visual.parse('[^1]: The Courier.\n');
    expect(paste(new Slice(source.content, 0, 0), 'Claim.[^1]\n').text).toBe('[^1]: The Courier.');
  });
});
