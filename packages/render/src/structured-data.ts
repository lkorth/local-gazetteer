import type { PageRecord, Photo, PlaceType } from '@local-gazetteer/core';
import { fullAddress } from '@local-gazetteer/core';
import type { RenderContext } from './context.js';
import type { RawHtml } from './html.js';
import { raw } from './html.js';
import { imageData } from './main-photo.js';

/**
 * Structured data for search engines, as JSON-LD with Schema.org types (decision 0010). Places,
 * the breadcrumbs of listings, photos and the home page have it. Pages about people never do, for
 * privacy.
 */
export type StructuredData = Readonly<Record<string, unknown>>;

/** A step of the breadcrumb that a listing shows. */
export interface Crumb {
  name: string;
  path: string;
}

/** What the page of a place is about. `placeType` is the primary one, and everyone may see `photo`. */
export function placeData(
  ctx: RenderContext,
  page: PageRecord,
  placeType: PlaceType | undefined,
  photo?: Photo,
): StructuredData {
  const address = page.address && fullAddress(page.address, ctx.config);
  return {
    '@context': 'https://schema.org',
    '@type': placeType?.schemaType ?? 'Place',
    name: page.title,
    ...(page.summary ? { description: page.summary } : {}),
    url: `${ctx.config.site.origin}/${page.slug}`,
    ...(photo ? { image: imageData(ctx, photo) } : {}),
    ...(address
      ? {
          address: {
            '@type': 'PostalAddress',
            streetAddress: address.street,
            addressLocality: address.locality,
            ...(address.region ? { addressRegion: address.region } : {}),
            ...(address.postalCode ? { postalCode: address.postalCode } : {}),
            ...(address.country ? { addressCountry: address.country } : {}),
          },
        }
      : {}),
    ...(page.location
      ? {
          geo: {
            '@type': 'GeoCoordinates',
            latitude: page.location.lat,
            longitude: page.location.lng,
          },
        }
      : {}),
  };
}

/** The site itself, for the home page. Search engines take the name of the site from it. */
export function websiteData({ config }: RenderContext): StructuredData {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: config.site.name,
    url: `${config.site.origin}/`,
  };
}

/** What the page of a photo is about. Everyone may see the photo. */
export function photoData(ctx: RenderContext, photo: Photo): StructuredData {
  return { '@context': 'https://schema.org', ...imageData(ctx, photo) };
}

/** The breadcrumb of a listing. The last crumb is the listing itself. */
export function breadcrumbData(ctx: RenderContext, crumbs: readonly Crumb[]): StructuredData {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map(({ name, path }, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name,
      item: `${ctx.config.site.origin}${path}`,
    })),
  };
}

/**
 * The element that holds structured data. Its type makes it data: a browser never runs it, so
 * the content security policy does not apply. No `<` stays in the JSON, so no text of a page
 * can end the element. That makes this use of `raw()` safe.
 */
export function structuredDataScript(data: StructuredData): RawHtml {
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return raw(`<script type="application/ld+json">${json}</script>\n`);
}
