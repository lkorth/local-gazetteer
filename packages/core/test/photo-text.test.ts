import { describe, expect, it } from 'vitest';
import type { Photo, PhotoInText } from '../src/index.js';
import {
  photoFilePath,
  photoIdOfImage,
  photoLine,
  photoPath,
  photosNamedIn,
  plainText,
  renderMarkdown,
  renderPhotos,
} from '../src/index.js';

const id = 'a1'.repeat(16);
const other = 'b2'.repeat(16);
const photo: Photo = {
  id,
  uploaderId: 'u-dot',
  uploaderName: 'Dot <b>',
  description: 'The mill',
  caption: 'In "May" & June',
  author: null,
  license: null,
  licenseUrl: null,
  sourceUrl: null,
  width: 1200,
  height: 900,
  widths: [320, 800, 1600],
  status: 'published',
  version: 1,
  createdAt: '2026-03-16T01:00:00.000Z',
  publishedAt: '2026-03-16T01:00:00.000Z',
  deletedBy: null,
};
const shown = (extra: Partial<Photo> = {}): PhotoInText => ({
  kind: 'photo',
  photo: { ...photo, ...extra },
  file: photoFilePath,
  page: photoPath(extra.id ?? id),
});
const siteOrigin = 'https://anytown.example';
const render = (markdown: string, found: Record<string, PhotoInText> = { [id]: shown() }) =>
  renderMarkdown(markdown, { siteOrigin, photo: (asked) => found[asked] });
/** The same with short words for the blocks, for tests of where these go. */
const outline = (markdown: string, found?: Record<string, PhotoInText>) =>
  render(markdown, found)
    .html.replace(/<figure.*?<\/figure>/gs, '[photo]')
    .replace(/<p class="photo-removed">.*?<\/p>/gs, '[removed]')
    .replace(/\s*\n/g, '')
    // Spaces at the end of a block don't show.
    .replace(/<p> /g, '<p>')
    .replace(/ (?=(<\/\w+>)+(\[|$))/g, '');
const line = `![A mill](/media/${id})`;

describe('a photo in a text', () => {
  it('has its sizes, its width and height, a caption and a credit', () => {
    const file = `/media/${id}`;
    expect(render(line).html).toBe(
      `<figure class="photo-figure"><picture><source type="image/webp" srcset="${file}-320.webp 320w, ${file}-800.webp 800w, ${file}-1600.webp 1200w" sizes="(min-width: 43rem) 40rem, 100vw">` +
        `<img src="${file}-1200.jpg" width="1200" height="900" alt="A mill" loading="lazy"></picture>` +
        `<figcaption>In "May" &#x26; June <span class="photo-credit"><a href="${file}">Photo by Dot &#x3C;b></a></span></figcaption></figure>`,
    );
  });

  it('says “By” if someone else made it, because that can be a map', () => {
    const made = { [id]: shown({ author: 'Crane & Sons', sourceUrl: 'https://maps.example/1' }) };
    const { html } = render(line, made);
    // The credit leads to the page of the photo, which has the link to the original.
    expect(html).toContain(`<a href="/media/${id}">By Crane &#x26; Sons</a>`);
    expect(html).not.toContain('maps.example');
  });

  it('has the words of the text for people who cannot see it, or else those of the table', () => {
    expect(render(line).html).toContain('alt="A mill"');
    expect(render(`![](/media/${id})`).html).toContain('alt="The mill"');
  });

  it('is found at every address that people copy, and then never shows the file itself', () => {
    for (const address of [
      `/media/${id}`,
      `${siteOrigin}/media/${id}?x=1#y`,
      `/media/${id}-800.webp`,
      `/media/${id}-1200.jpg`,
      `/account/photos/${id}/800.webp`,
      `/account/photos/${id}/1200.jpg`,
      `/admin/photos/${id}/800.webp`,
      `/%6dedia/${id}`,
      `/media/../media/${id}`,
    ]) {
      expect(outline(`![A mill](${address})`), address).toBe('[photo]');
      expect(outline(`![A mill](${address})`, {}), address).toBe('');
    }
    expect(outline(`![A mill][m]\n\n[m]: /media/${id}`)).toBe('[photo]');
  });

  it('is a block of its own', () => {
    expect(outline(`Before ${line} after`)).toBe('<p>Before</p>[photo]<p>after</p>');
    expect(outline(`Before\n${line}\nafter`)).toBe('<p>Before</p>[photo]<p>after</p>');
    expect(outline(`${line}\n${line}`)).toBe('[photo][photo]');
    expect(outline(`**big ${line}**`)).toBe('<p><strong>big</strong></p>[photo]');
    expect(outline(`## Mill ${line} house`)).toMatch(/^<h2[^>]*>Mill\s+house<\/h2>\[photo\]$/);
    expect(outline(`- ${line}\n- b`)).toBe('<ul><li>[photo]</li><li>b</li></ul>');
    expect(outline(`> ${line}`)).toBe('<blockquote>[photo]</blockquote>');
    expect(outline(`| a |\n|---|\n| ${line} |`)).toContain('<td>[photo]</td>');
  });

  it('is not inside a link of the text, because its credit is a link', () => {
    expect(outline(`[${line}](/diner)`)).toBe('[photo]');
    expect(outline(`[See ${line}](/diner)`)).toBe('<p><a href="/diner">See</a></p>[photo]');
    expect(render(`[${line}](/diner)`).links).toEqual(['diner']);
  });

  it('can be there more than once, and is named once', () => {
    const result = render(`${line}\n\n![B](/media/${other})\n\n${line}`);
    expect(result.html.match(/<figure/g)).toHaveLength(2);
    expect(result.photos).toEqual([id, other]);
  });

  it('can have a note', () => {
    const note = { text: 'Waits <now>.', link: { path: '/admin/x', text: 'Decide' } };
    const { html } = render(line, { [id]: { ...shown(), note } as PhotoInText });
    expect(html).toContain(
      '<span class="photo-note">Waits &#x3C;now>. <a href="/admin/x">Decide</a></span>',
    );
    expect(render(line, { [id]: { kind: 'note', note } }).html).toBe(
      '<p class="photo-removed">Waits &#x3C;now>. <a href="/admin/x">Decide</a></p>',
    );
  });

  it('counts as text of the page', () => {
    expect(render(line).hasText).toBe(true);
  });
});

describe('a photo that was removed', () => {
  const removed = { [id]: { kind: 'removed' as const } };

  it('leaves a block without a word about it', () => {
    const { html, hasText, missingPhotos } = render(
      `![Secret "words"](/media/${id} "More")`,
      removed,
    );
    expect(html).toBe('<p class="photo-removed">This photo was removed</p>');
    expect(hasText).toBe(false);
    expect(missingPhotos).toEqual([]);
  });

  it('is a block of its own too', () => {
    expect(outline(`Before ${line} after`, removed)).toBe('<p>Before</p>[removed]<p>after</p>');
  });
});

describe('a photo that shows nothing', () => {
  it('leaves no trace', () => {
    for (const markdown of [
      line,
      `- ${line}`,
      `> ${line}`,
      `[${line}](/diner)`,
      `## ${line}`,
      `**${line}**`,
      `1. - ${line}`,
    ])
      expect(outline(markdown, {}), markdown).toBe('');
    expect(outline(`- a\n- ${line}`, {})).toBe('<ul><li>a</li></ul>');
    expect(outline(`| a |\n|---|\n| ${line} |`, {})).toContain('<td></td>');
    expect(render(line, {}).hasText).toBe(false);
  });

  it('is told apart from one that exists only by the lookup', () => {
    const result = render(`${line}\n\n![x](/media/mill.jpg)\n\n![y](/media/)`, {});
    expect(result.photos).toEqual([id]);
    expect(result.missingPhotos).toEqual([`/media/${id}`, '/media/mill.jpg', '/media/']);
    expect(renderMarkdown(line, { siteOrigin }).missingPhotos).toEqual([`/media/${id}`]);
  });

  it('keeps the same links, so that the links of a page do not depend on its photos', () => {
    const markdown = `[${line}](/diner)`;
    expect(render(markdown, {}).links).toEqual(render(markdown).links);
  });
});

describe('the main photo of the page', () => {
  const without = (markdown: string) =>
    renderMarkdown(markdown, { siteOrigin, photo: () => shown(), mainPhoto: id });

  it('is left out of the text without a trace, and still counts as named', () => {
    const { html, photos, missingPhotos } = without(`Before.\n\n- ${line}\n\nAfter.`);
    expect(html.replace(/\s+/g, '')).toBe('<p>Before.</p><p>After.</p>');
    expect(photos).toEqual([id]);
    expect(missingPhotos).toEqual([]);
  });

  it('is no text of the page, and other photos stay', () => {
    expect(without(line).hasText).toBe(false);
    expect(without(`![x](/media/${other})`).html).toContain('<figure');
  });
});

it('nobody can write the markup of a photo', () => {
  const { html, photos } = render(
    `<figure class="photo-figure"><picture><source srcset="/media/${id}"><img src="/media/${id}" srcset="x"></picture></figure>\n\n<p class="photo-removed">This photo was removed</p>\n\ntext`,
  );
  expect(html).not.toMatch(/figure|picture|source|img|class/);
  expect(photos).toEqual([]);
});

describe('a photo inside a link to another site', () => {
  it.each(['See IMAGE', 'See IMAGE more', 'IMAGE more'])('%s: every part says so', (words) => {
    const label = words.replace('IMAGE', `![x](/media/${id})`);
    const { html } = render(`[${label}](https://other.example)`);
    const links = [...html.matchAll(/<a [^>]*target="_blank".*?<\/a>/g)].map(([link]) => link);
    expect(links).toHaveLength(words.split('IMAGE').filter(Boolean).length);
    for (const link of links)
      expect(link).toMatch(/<span class="visually-hidden"> \(opens in a new tab\)<\/span><\/a>$/);
    expect(html).toContain('<figure class="photo-figure">');
  });

  it('leaves no link if it was the only thing in it', () => {
    const { html } = render(`Old [![x](/media/${id})](https://other.example) mill`);
    expect(html).not.toContain('other.example');
    expect(render(`Old [![x](/media/${other})](https://other.example) mill`).html).toBe(
      '<p>Old  mill</p>',
    );
  });
});

describe('photoIdOfImage', () => {
  it('knows only addresses of photos', () => {
    expect(photoIdOfImage(`/media/${id}`)).toBe(id);
    expect(photoIdOfImage('/media/%zz')).toBeNull();
    expect(photoIdOfImage('/assets/mill.jpg')).toBeUndefined();
    expect(photoIdOfImage(`/assets/${id}.png`)).toBeUndefined();
    expect(photoIdOfImage(`/assets/${id}-12345678.png`)).toBeUndefined();
    expect(photoIdOfImage(`/x/media/${id}`)).toBeUndefined();
    for (const start of ['/account/photos/', '/admin/photos/'])
      expect(photoIdOfImage(`${start}${id}/800.webp`)).toBe(id);
  });
});

describe('photoLine', () => {
  it('gives back every description', () => {
    for (const description of [
      'The mill',
      'A [link](/x) and ] or [',
      'Back\\slash \\] and \\',
      '*a* _b_ `c` ~~d~~ <e> &amp; ^f ![g](h)',
      'https://site.example/x and www.site.example',
      '[[mill|The mill]] and | pipes',
      '# 1. - no list',
      ' two  spaces "and" quotes ',
    ]) {
      const html = render(photoLine({ id, description })).html;
      const alt = /alt="([^"]*)"/.exec(html)?.[1] ?? '';
      const plain = alt
        .replaceAll('&#x22;', '"')
        .replaceAll('&#x60;', '`')
        .replaceAll('&#x3C;', '<')
        .replaceAll('&#x26;', '&');
      expect(plain, description).toBe(description);
    }
    expect(photoLine(photo)).toBe(`![The mill](/media/${id})`);
  });
});

it('renderPhotos shows photos without the text around them', () => {
  const lookup = (asked: string): PhotoInText | undefined =>
    asked === id ? shown() : { kind: 'removed' };
  const html = renderPhotos([id, other], { siteOrigin, photo: lookup });
  expect(html).toContain('alt="The mill"');
  expect(html).toContain('This photo was removed');
  expect(renderPhotos([id], { siteOrigin, photo: () => undefined })).toBe('');
  expect(photosNamedIn(`${line} ${line}`, siteOrigin)).toEqual([id]);
});

it('the words about a photo are not in the search index', () => {
  expect(plainText(`Old ${line} mill`)).not.toContain('A mill');
  expect(plainText(`![A mill][m]\n\n[m]: ${siteOrigin}/media/${id}`)).not.toContain('A mill');
  expect(plainText(line)).not.toContain('media');
  expect(plainText('![A statue](/assets/statue.jpg)')).toContain('A statue');
  for (const path of ['statue.jpg', 'media/statue.jpg'])
    expect(plainText(`![A statue](https://other.example/${path})`)).toContain('A statue');
});
