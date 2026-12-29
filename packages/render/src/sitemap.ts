import type { GazetteerConfig, SitemapEntry } from '@local-gazetteer/core';
import { html } from './html.js';

/**
 * The sitemap as XML. `html` escapes the values with entities that XML knows too. Search engines
 * ignore `changefreq` and `priority`, so it has neither.
 */
export function renderSitemap(config: GazetteerConfig, entries: readonly SitemapEntry[]): string {
  const urls = entries.map(
    ({ path, lastmod }) =>
      html`<url><loc>${config.site.origin}${path}</loc>${lastmod ? html`<lastmod>${lastmod}</lastmod>` : ''}</url>\n`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n${html`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}</urlset>`}\n`;
}
