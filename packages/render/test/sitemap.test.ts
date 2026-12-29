import { describe, expect, it } from 'vitest';
import { renderSitemap } from '../src/index.js';
import { ctx } from './fixtures.js';

describe('renderSitemap', () => {
  it('lists full addresses, with a date where there is one, and escapes them', () => {
    const entries = [{ path: '/' }, { path: '/a&<b>"c\'', lastmod: '2026-02-01T00:00:00.000Z' }];
    expect(renderSitemap(ctx.config, entries)).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>https://anytown.example/</loc></url>
<url><loc>https://anytown.example/a&amp;&lt;b&gt;&quot;c&#39;</loc><lastmod>2026-02-01T00:00:00.000Z</lastmod></url>
</urlset>
`);
  });
});
