import type { PageRecord, Photo, PhotoInText } from '@local-gazetteer/core';
import { photoFilePath, photoPath, withRetired } from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import {
  renderEventCategory,
  renderEventCategoryIndex,
  renderHome,
  renderPage,
  renderPlaceType,
  renderTag,
} from '../src/index.js';
import { ctx, diner, photo, summaries } from './fixtures.js';

const SCRIPT = /<script type="application\/ld\+json">(.*?)<\/script>/gs;

function data(html: string): unknown[] {
  return [...html.matchAll(SCRIPT)].map((m) => JSON.parse(m[1] ?? '') as unknown);
}

const render = (page: PageRecord, context = ctx, mainPhoto?: PhotoInText) =>
  renderPage(context, { page, bodyHtml: '', hasText: false, backlinks: [], mainPhoto });

const fair: PageRecord = {
  slug: 'annual-fair',
  title: 'Annual Fair',
  type: 'event-series',
  eventCategories: ['festival', 'meeting'],
  tags: [],
  currentRevisionId: 'rev-9',
  createdAt: '2026-01-01T12:00:00.000Z',
  updatedAt: '2026-01-01T12:00:00.000Z',
};

describe('structured data', () => {
  it('describes a place with the type of its primary place type and its coordinates', () => {
    const vocabulary = {
      ...ctx.vocabulary,
      placeTypes: ctx.vocabulary.placeTypes.map((t) =>
        t.slug === 'restaurant' ? { ...t, schemaType: 'Restaurant' as const } : t,
      ),
    };
    expect(data(render({ ...diner, otherPlaceTypes: ['park'] }, { ...ctx, vocabulary }))).toEqual([
      {
        '@context': 'https://schema.org',
        '@type': 'Restaurant',
        name: "Lucky's Diner",
        description: 'Pancakes & coffee since 1952.',
        url: 'https://anytown.example/luckys-diner',
        geo: { '@type': 'GeoCoordinates', latitude: 40.01, longitude: -100.02 },
      },
    ]);
  });

  it('leaves out a place that has closed, because no type can say so', () => {
    expect(data(render({ ...diner, former: true }))).toEqual([]);
  });

  it('says nothing about an event series, whether it still takes place or not', () => {
    expect(data(render(fair))).toEqual([]);
    expect(data(render({ ...fair, former: true }))).toEqual([]);
  });

  it('has the address, with the parts that the configuration adds', () => {
    const street = '112 Hill Street';
    const address = (config = ctx.config) =>
      (
        data(render({ ...diner, address: { street } }, { ...ctx, config })) as {
          address: unknown;
        }[]
      )[0]?.address;
    expect(address()).toEqual({
      '@type': 'PostalAddress',
      streetAddress: street,
      addressLocality: 'Anytown',
    });
    const shared = { region: 'XX', postalCode: '00000', country: 'US' };
    expect(address({ ...ctx.config, address: shared })).toEqual({
      '@type': 'PostalAddress',
      streetAddress: street,
      addressLocality: 'Anytown',
      addressRegion: 'XX',
      postalCode: '00000',
      addressCountry: 'US',
    });
  });

  it('calls a place a Place when its type says no more, and leaves out what is not known', () => {
    const plain: PageRecord = {
      slug: 'nook',
      title: 'Nook',
      type: 'place',
      tags: [],
      currentRevisionId: 'rev-8',
      createdAt: diner.createdAt,
      updatedAt: diner.updatedAt,
    };
    expect(data(render(plain))).toEqual([
      {
        '@context': 'https://schema.org',
        '@type': 'Place',
        name: 'Nook',
        url: 'https://anytown.example/nook',
      },
    ]);
  });

  it('is only for places, so a page about a person has none', () => {
    const types = ['person-or-group', 'event', 'history', 'topic'] as const;
    for (const type of types) expect(data(render({ ...fair, type })), type).toEqual([]);
  });

  it('cannot be ended early by the text of a page', () => {
    const title = '</script><script>alert(1)</script><!--';
    const out = render({ ...diner, title });
    expect(out).not.toContain('<script>alert');
    expect(data(out)).toMatchObject([{ name: title }]);
  });

  it('repeats the breadcrumb of a listing, and ends with the listing', () => {
    const placeType = ctx.vocabulary.placeTypes[0]!;
    const crumb = (position: number, name: string, path: string) => ({
      '@type': 'ListItem',
      position,
      name,
      item: `https://anytown.example${path}`,
    });
    expect(data(renderPlaceType(ctx, { placeType, pages: [diner] }))).toEqual([
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          crumb(1, 'Places', '/types'),
          crumb(2, 'Food and drink', '/types/food-and-drink'),
          crumb(3, 'Restaurants', '/types/restaurant'),
        ],
      },
    ]);
    const tag = ctx.vocabulary.tags[0]!;
    expect(data(renderTag(ctx, { tag, pages: [] }))).toMatchObject([
      { itemListElement: [crumb(1, 'Tags', '/tags'), crumb(2, 'breakfast', '/tags/breakfast')] },
    ]);
  });
});

describe('event categories', () => {
  const [festival, meeting] = ctx.vocabulary.eventCategories;

  it('link from an event to their listings', () => {
    expect(render(fair)).toContain(
      '<a href="/events/festival">Festival</a>, <a href="/events/meeting">Public meeting</a>',
    );
  });

  it('have a listing with the plural name and a way to describe them', () => {
    const out = renderEventCategory(ctx, { category: festival!, pages: [fair] });
    expect(out).toContain('<h1>Festivals</h1>');
    expect(out).toContain('<p class="breadcrumb"><a href="/events">Events</a></p>');
    expect(out).toContain('<a href="/annual-fair">Annual Fair</a>');
    expect(out).toContain('href="/edit/events/festival"');
  });

  it('are in the index and on the home page once they have events or a description', () => {
    const index = renderEventCategoryIndex(ctx, [{ ...fair, eventCategories: ['festival'] }]);
    expect(index).toContain('<a href="/events/festival">Festivals</a> <span class="count">1<');
    expect(index).not.toContain('Public meetings');
    const described = { ...fair, slug: 'events/meeting', type: 'description' as const };
    const page = { ...described, eventCategories: [], summary: 'Open to all.' };
    expect(renderEventCategoryIndex(ctx, [page])).toContain('<p>Open to all.</p>');
    expect(renderEventCategoryIndex(ctx, summaries)).toContain('No event categories yet.');
    expect(renderHome(ctx, { recent: [], pages: [fair] })).toContain('<h2>Events</h2>');
    expect(renderHome(ctx, { recent: [], pages: summaries })).not.toContain('<h2>Events</h2>');
  });

  it('count under the replacement of a retired one', () => {
    const vocabulary = withRetired(
      ctx.vocabulary,
      { ...meeting!, kind: 'event-category' },
      'festival',
    );
    const pages = [{ ...fair, eventCategories: ['meeting'] }];
    expect(renderEventCategoryIndex({ ...ctx, vocabulary }, pages)).toContain('Festivals');
  });
});

describe('the type of a place whose place type retired', () => {
  const retire = (replacement: string | null) => {
    const [restaurant] = ctx.vocabulary.placeTypes;
    const entry = { ...restaurant!, kind: 'place-type' as const };
    return { ...ctx, vocabulary: withRetired(ctx.vocabulary, entry, replacement) };
  };

  it('comes from the replacement, and never from another place type', () => {
    expect(data(render(diner, retire('park')))).toMatchObject([{ '@type': 'Park' }]);
    const also = { ...diner, otherPlaceTypes: ['park'] };
    expect(data(render(also, retire(null)))).toMatchObject([{ '@type': 'Place' }]);
  });
});

describe('the main photo', () => {
  const show = (extra: Partial<Photo> = {}): PhotoInText => ({
    kind: 'photo',
    photo: { ...photo, ...extra },
    file: photoFilePath,
    page: photoPath(photo.id),
  });
  const image = (extra: Partial<Photo> = {}) =>
    (data(render(diner, ctx, show(extra)))[0] as { image?: unknown }).image;
  const address = `https://anytown.example/media/${photo.id}`;

  it('is the image of a place, with what the site knows about it', () => {
    expect(image()).toEqual({
      '@type': 'ImageObject',
      contentUrl: `${address}-1200.jpg`,
      url: address,
      width: 1200,
      height: 900,
      caption: 'In the spring of 2025',
      creator: { '@type': 'Person', name: 'Dot' },
      license: 'https://license.example/by-sa',
      creditText: 'Dot',
      acquireLicensePage: address,
    });
    expect(
      image({ caption: '', author: 'Sam', licenseUrl: null, license: 'Sam said yes' }),
    ).toEqual({
      '@type': 'ImageObject',
      contentUrl: `${address}-1200.jpg`,
      url: address,
      width: 1200,
      height: 900,
      creator: { '@type': 'Person', name: 'Sam' },
      creditText: 'Sam',
      acquireLicensePage: address,
    });
  });

  it('adds no data to a page that has none', () => {
    expect(data(render(fair, ctx, show()))).toEqual([]);
    expect(data(render({ ...diner, former: true }, ctx, show()))).toEqual([]);
  });

  it('is not there after its removal, or while it waits', () => {
    const only = (found: PhotoInText) => render(diner, ctx, found);
    expect(only({ kind: 'removed' })).not.toMatch(/ImageObject|og:image|summary_large_image/);
    expect(image({ status: 'waiting' })).toBeUndefined();
    expect(only(show({ status: 'waiting' }))).not.toMatch(/og:image|summary_large_image/);
  });
});
