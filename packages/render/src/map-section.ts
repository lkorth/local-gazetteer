import { BASEMAP_PREFIX, OPENSTREETMAP_CREDIT } from '@local-gazetteer/core';
import type { RenderContext } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { externalLink } from './links.js';

/** What the elements that hold a map share. The map script reads the data attributes. */

/** The part of the world that a map of the locality shows. */
export function localityView({ config }: RenderContext): RawHtml {
  const { center, zoom, bounds } = config.map;
  const { sw, ne } = bounds;
  return html` data-center="${center.lng},${center.lat}" data-zoom="${zoom}" data-bounds="${sw.lng},${sw.lat},${ne.lng},${ne.lat}"`;
}

export function basemapAttribute({ config }: RenderContext): RawHtml | '' {
  const { basemap } = config.map;
  return basemap ? html` data-basemap="/${BASEMAP_PREFIX}${basemap.file}"` : '';
}

export function mapCredit(ctx: RenderContext): RawHtml | '' {
  const { basemap } = ctx.config.map;
  if (!basemap) return '';
  const { name, url } = basemap.credit ?? OPENSTREETMAP_CREDIT;
  return html`\n<p class="map-credit">Map data: ${externalLink(ctx, url, name)}</p>`;
}
