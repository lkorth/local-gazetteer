import type { Photo } from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import type { PageView } from '../src/index.js';
import { mainPhoto, photoInText, renderArea, renderPage, renderTag } from '../src/index.js';
import { ctx, diner, oldTown, photo } from './fixtures.js';

const shown = (extra: Partial<Photo> = {}) => photoInText({ ...photo, ...extra }, null, 'main');
const view = (extra: Partial<PageView> = {}): PageView => ({
  page: diner,
  bodyHtml: '<p>Pancakes.</p>',
  hasText: true,
  backlinks: [],
  mainPhoto: shown(),
  ...extra,
});
const meta = (html: string) =>
  Object.fromEntries(
    [...html.matchAll(/<meta (?:property|name)="((?:og|twitter):[^"]+)" content="([^"]*)">/g)].map(
      ([, name, value]) => [name, value],
    ),
  );
const file = `/media/${photo.id}`;

describe('the main photo of a page', () => {
  it('is between the title and the text, with its size and without lazy loading', () => {
    const out = renderPage(ctx, view());
    expect(out).toMatch(
      /<\/header>\s*<figure class="main-photo">.*?<\/figure>\s*<div class="page-body">/s,
    );
    expect(out).toContain(`${file}-800.webp 800w, ${file}-1600.webp 1200w" sizes=`);
    expect(out).toContain(
      `<img src="${file}-1200.jpg" width="1200" height="900" alt="A &lt;red&gt; brick library">`,
    );
    expect(out).not.toContain('loading="lazy"');
    expect(out).toContain(
      `<figcaption><span class="main-photo-caption">In the spring of 2025</span> <span class="photo-credit"><a href="${file}">Photo by Dot</a></span></figcaption>`,
    );
  });

  it('says “By” if someone else made it, because that can be a map', () => {
    const map = String(mainPhoto(shown({ author: 'Crane <Maps>' })));
    expect(map).toContain(`<a href="${file}">By Crane &lt;Maps&gt;</a>`);
  });

  it('has its caption at its side if it is not wide', () => {
    expect(String(mainPhoto(shown({ width: 900, height: 1200 })))).toContain('main-photo--tall');
    expect(String(mainPhoto(shown()))).not.toContain('main-photo--tall');
  });

  it('is on the listing that shows a description page too', () => {
    const page = view({ page: oldTown });
    const area = ctx.vocabulary.areas[0]!;
    const tag = ctx.vocabulary.tags[0]!;
    for (const out of [
      renderArea(ctx, { area, pages: [], page }),
      renderTag(ctx, { tag, pages: [], page }),
    ]) {
      expect(out).toContain('<figure class="main-photo">');
      expect(meta(out)['og:image']).toBe(`https://anytown.example${file}-1200.jpg`);
    }
  });

  it('is a block without a word about it after it was removed', () => {
    const out = renderPage(ctx, view({ mainPhoto: shown({ status: 'hidden' }) }));
    expect(out).toMatch(/<\/header>\s*<p class="photo-removed">This photo was removed<\/p>/);
    expect(out).not.toContain(photo.id);
    expect(Object.keys(meta(out)).filter((name) => name.startsWith('og:image'))).toEqual([]);
    expect(meta(out)['twitter:card']).toBe('summary');
  });

  it('tells its uploader and reviewers what to do about a rejected one', () => {
    const rejected = { ...photo, status: 'rejected' as const, publishedAt: null };
    const note = (place: 'text' | 'main') =>
      photoInText(rejected, { id: photo.uploaderId, trustLevel: 'new' }, place);
    expect(String(mainPhoto(note('main')))).toContain('Choose another main photo, or none.');
    expect(String(mainPhoto(note('main')))).not.toContain('Take its line');
  });
});

describe('a link preview', () => {
  it('has the photo with its full address, its size and its description', () => {
    expect(meta(renderPage(ctx, view()))).toEqual({
      'og:type': 'website',
      'og:title': 'Lucky&#39;s Diner',
      'og:description': 'Pancakes &amp; coffee since 1952.',
      'og:url': 'https://anytown.example/luckys-diner',
      'og:site_name': 'The Anytown Gazetteer',
      'og:image': `https://anytown.example${file}-1200.jpg`,
      'og:image:type': 'image/jpeg',
      'og:image:width': '1200',
      'og:image:height': '900',
      'og:image:alt': 'A &lt;red&gt; brick library',
      'twitter:card': 'summary_large_image',
    });
  });

  it('has no picture for a page without a main photo', () => {
    const tags = meta(renderPage(ctx, view({ mainPhoto: undefined })));
    expect(tags['og:title']).toBe('Lucky&#39;s Diner');
    expect(Object.keys(tags).filter((name) => name.startsWith('og:image'))).toEqual([]);
    expect(tags['twitter:card']).toBe('summary');
  });

  it('says how large the JPEG file really is', () => {
    const size = (extra: Partial<Photo>) => {
      const tags = meta(renderPage(ctx, view({ mainPhoto: shown(extra) })));
      return [tags['og:image:width'], tags['og:image:height']];
    };
    const all = [320, 800, 1600, 2400];
    expect(size({ width: 5000, height: 4000, widths: all })).toEqual(['1200', '960']);
    expect(size({ width: 700, height: 500, widths: [320, 800] })).toEqual(['700', '500']);
  });
});
