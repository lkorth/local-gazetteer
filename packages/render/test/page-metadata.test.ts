import type { PageRecord, PageSummary, Photo } from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import type { PageView } from '../src/index.js';
import {
  photoInText,
  renderArea,
  renderAreaIndex,
  renderEmptyListing,
  renderEventCategory,
  renderEventCategoryIndex,
  renderGroup,
  renderHome,
  renderNotFound,
  renderOffline,
  renderPage,
  renderPhotoPage,
  renderPlaceType,
  renderPlaceTypeIndex,
  renderRecent,
  renderRemovedPhoto,
  renderSearch,
  renderTag,
  renderTagIndex,
} from '../src/index.js';
import { ctx, diner, oldTown, photo, recent, summaries } from './fixtures.js';

const origin = 'https://anytown.example';
const area = ctx.vocabulary.areas[0]!;
const group = ctx.vocabulary.groups[0]!;
const placeType = ctx.vocabulary.placeTypes[0]!;
const category = ctx.vocabulary.eventCategories[0]!;
const tag = ctx.vocabulary.tags[0]!;

const view = (page: PageRecord, extra: Partial<PageView> = {}): PageView => ({
  page,
  bodyHtml: '<p>Words.</p>',
  hasText: true,
  backlinks: [],
  ...extra,
});
const shown = (extra: Partial<Photo> = {}) => photoInText({ ...photo, ...extra }, null, 'main');
const person: PageRecord = {
  ...diner,
  slug: 'ada-field',
  title: 'Ada Field',
  type: 'person-or-group',
  summary: 'Ran the mill.',
};
const fair: PageSummary = {
  slug: 'annual-fair',
  title: 'Annual Fair',
  type: 'event-series',
  tags: [tag.slug],
  eventCategories: [category.slug],
  updatedAt: '2026-02-01T00:00:00.000Z',
};
const all = [...summaries, fair];

const meta = (html: string) =>
  Object.fromEntries(
    [...html.matchAll(/<meta (?:property|name)="([^"]+)" content="([^"]*)"/g)].map(
      ([, name, value]) => [name!, value!],
    ),
  );
const data = (html: string) =>
  [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(
    ([, json]) => JSON.parse(json!) as Record<string, unknown>,
  );
const dataTypes = (html: string) => data(html).map((d) => d['@type']);

const BASIC = ['og:type', 'og:title', 'og:description', 'og:url', 'og:site_name'];
const IMAGE = ['og:image', 'og:image:type', 'og:image:width', 'og:image:height', 'og:image:alt'];
const preview = (html: string) => Object.keys(meta(html)).filter((n) => /^(og|twitter):/.test(n));

describe('the tags of each kind of page', () => {
  const plain = [...BASIC, 'twitter:card'];
  const pictured = [...BASIC, ...IMAGE, 'twitter:card'];

  it.each([
    ['home', renderHome(ctx, { recent, pages: all }), '/', plain, ['WebSite']],
    ['a place', renderPage(ctx, view(diner)), '/luckys-diner', plain, ['Place']],
    [
      'a place with a photo',
      renderPage(ctx, view(diner, { mainPhoto: shown() })),
      '/luckys-diner',
      pictured,
      ['Place'],
    ],
    ['a person', renderPage(ctx, view(person)), '/ada-field', plain, []],
    [
      'a person with a photo',
      renderPage(ctx, view(person, { mainPhoto: shown() })),
      '/ada-field',
      pictured,
      [],
    ],
    ['recent changes', renderRecent(ctx, recent), '/recent', plain, []],
    ['the areas', renderAreaIndex(ctx, all), '/areas', plain, []],
    [
      'an area',
      renderArea(ctx, { area, pages: all }),
      '/areas/old-town',
      plain,
      ['BreadcrumbList'],
    ],
    ['the place types', renderPlaceTypeIndex(ctx, all), '/types', plain, []],
    [
      'a group',
      renderGroup(ctx, { group, pages: all }),
      `/types/${group.slug}`,
      plain,
      ['BreadcrumbList'],
    ],
    [
      'a place type',
      renderPlaceType(ctx, { placeType, pages: all }),
      `/types/${placeType.slug}`,
      plain,
      ['BreadcrumbList'],
    ],
    ['the events', renderEventCategoryIndex(ctx, all), '/events', plain, []],
    [
      'an event category',
      renderEventCategory(ctx, { category, pages: [fair] }),
      '/events/festival',
      plain,
      ['BreadcrumbList'],
    ],
    ['the tags', renderTagIndex(ctx, all), '/tags', plain, []],
    ['a tag', renderTag(ctx, { tag, pages: all }), `/tags/${tag.slug}`, plain, ['BreadcrumbList']],
    ['a photo', renderPhotoPage(ctx, photo, []), `/media/${photo.id}`, pictured, ['ImageObject']],
  ])('%s', (_name, out, path, tags, types) => {
    expect(preview(out)).toEqual(tags);
    expect(meta(out)).toMatchObject({
      robots: 'max-image-preview:large',
      'og:type': 'website',
      'og:url': `${origin}${path}`,
      'og:site_name': 'The Anytown Gazetteer',
      'og:description': meta(out).description,
      'twitter:card': tags === pictured ? 'summary_large_image' : 'summary',
    });
    expect(out).toContain(`<link rel="canonical" href="${origin}${path}">`);
    expect(dataTypes(out)).toEqual(types);
  });

  it.each([
    ['the offline page', renderOffline(ctx)],
    [
      'the search page',
      renderSearch(ctx, {
        query: '',
        filter: {},
        results: [],
        more: false,
        vocabulary: ctx.vocabulary,
      }),
    ],
    ['a removed photo', renderRemovedPhoto(ctx, photo.id)],
  ])('%s stays out of search engines and has no preview', (_name, out) => {
    expect(meta(out).robots).toBe('noindex');
    expect(preview(out)).toEqual([]);
    expect(data(out)).toEqual([]);
  });

  it.each([
    ['a missing page', renderNotFound(ctx, '/nothing', 'nothing')],
    [
      'an entry with nothing on it',
      renderEmptyListing(ctx, '/types/park', { name: 'Parks', storageSlug: 'types/park' }),
    ],
  ])('%s has no preview', (_name, out) => {
    expect(preview(out)).toEqual([]);
    expect(data(out)).toEqual([]);
  });
});

describe('the description of a wiki page', () => {
  const bare = { ...person, summary: undefined };
  const description = (out: string) => meta(out).description;
  const excerpt = 'Born in "Anytown".';

  it('is its summary, or else the start of its text', () => {
    expect(description(renderPage(ctx, view(person, { excerpt })))).toBe('Ran the mill.');
    const out = renderPage(ctx, view(bare, { excerpt }));
    expect(description(out)).toBe('Born in &quot;Anytown&quot;.');
    expect(meta(out)['og:description']).toBe(description(out));
  });

  it('is the description of the site for an empty text', () => {
    const site = { ...ctx.config.site, description: 'All about Anytown.' };
    const configured = { ...ctx, config: { ...ctx.config, site } };
    const empty = view(bare, { excerpt: '', hasText: false, bodyHtml: '' });
    expect(description(renderPage(configured, empty))).toBe('All about Anytown.');
    expect(description(renderPage(ctx, empty))).toBeUndefined();
  });

  it('stays out of the structured data of a place', () => {
    const [place] = data(renderPage(ctx, view({ ...diner, summary: undefined }, { excerpt })));
    expect(place).not.toHaveProperty('description');
  });
});

describe('the site in structured data', () => {
  it('has the name and the address of the home page', () => {
    expect(data(renderHome(ctx, { recent: [], pages: [] }))).toEqual([
      {
        '@context': 'https://schema.org',
        '@type': 'WebSite',
        name: 'The Anytown Gazetteer',
        url: `${origin}/`,
      },
    ]);
  });
});

describe('the description of the home page and of listings', () => {
  const description = (out: string) => meta(out).description;

  it('is made from the names of the locality and of the entry', () => {
    const label = 'the Village of Anytown';
    expect(description(renderHome(ctx, { recent, pages: all }))).toBe(
      `A guide to ${label}, written by people who live there.`,
    );
    expect(description(renderAreaIndex(ctx, all))).toBe(
      `Neighborhoods in ${label}, and the pages about each one.`,
    );
    expect(description(renderArea(ctx, { area, pages: all }))).toBe(
      `Pages about Old Town, part of ${label}.`,
    );
    expect(description(renderPlaceTypeIndex(ctx, all))).toBe(`Places in ${label}, by type.`);
    expect(description(renderGroup(ctx, { group, pages: all }))).toBe(
      `Food and drink in ${label}.`,
    );
    expect(description(renderPlaceType(ctx, { placeType, pages: all }))).toBe(
      `Restaurants in ${label}.`,
    );
    expect(description(renderEventCategoryIndex(ctx, all))).toBe(
      `Events in ${label}, by category.`,
    );
    expect(description(renderEventCategory(ctx, { category, pages: [fair] }))).toBe(
      `Festivals in ${label}.`,
    );
    expect(description(renderTagIndex(ctx, all))).toBe(`Browse pages about ${label} by tag.`);
    expect(description(renderTag(ctx, { tag, pages: all }))).toBe(
      `Pages about ${label} with the tag “${tag.name}”.`,
    );
    expect(description(renderRecent(ctx, recent))).toBe(
      `Pages about ${label} that people edited recently.`,
    );
  });

  it('is the description of the site on the home page, if the site has one', () => {
    const site = { ...ctx.config.site, description: 'All about Anytown.' };
    const configured = { ...ctx, config: { ...ctx.config, site } };
    expect(description(renderHome(configured, { recent, pages: all }))).toBe('All about Anytown.');
    // A listing says what it lists instead.
    expect(description(renderPlaceTypeIndex(configured, all))).toBe(
      'Places in the Village of Anytown, by type.',
    );
    expect(description(renderTagIndex(configured, []))).toBeUndefined();
  });

  it.each([
    ['the areas', renderAreaIndex(ctx, [])],
    ['an area', renderArea(ctx, { area, pages: [] })],
    ['the place types', renderPlaceTypeIndex(ctx, [])],
    ['a group', renderGroup(ctx, { group, pages: [] })],
    ['a place type', renderPlaceType(ctx, { placeType, pages: [] })],
    ['the events', renderEventCategoryIndex(ctx, [])],
    ['an event category', renderEventCategory(ctx, { category, pages: [] })],
    ['the tags', renderTagIndex(ctx, [])],
    ['a tag', renderTag(ctx, { tag, pages: [] })],
    ['recent changes', renderRecent(ctx, [])],
  ])('is left out of %s with nothing on it', (_name, out) => {
    expect(description(out)).toBeUndefined();
    expect(meta(out)['og:description']).toBeUndefined();
    expect(meta(out)['og:title']).toBeDefined();
  });

  it('is the summary of the description page, or else the start of its text', () => {
    const page = view(oldTown, { excerpt: 'It began at the square.' });
    expect(description(renderArea(ctx, { area, pages: all, page }))).toBe(oldTown.summary);
    const bare = { ...page, page: { ...oldTown, summary: undefined } };
    expect(description(renderArea(ctx, { area, pages: all, page: bare }))).toBe(
      'It began at the square.',
    );
    expect(description(renderArea(ctx, { area, pages: all, page: { ...bare, excerpt: '' } }))).toBe(
      'Pages about Old Town, part of the Village of Anytown.',
    );
  });
});

describe('the text in the tags', () => {
  const title = 'The "Old" <Mill> & Co';
  const out = renderPage(ctx, view({ ...diner, title, summary: '"Ground" </script><b>here</b>' }));

  it('is escaped', () => {
    expect(meta(out)['og:title']).toBe('The &quot;Old&quot; &lt;Mill&gt; &amp; Co');
    expect(meta(out)['og:description']).toBe(
      '&quot;Ground&quot; &lt;/script&gt;&lt;b&gt;here&lt;/b&gt;',
    );
    expect(out).not.toContain('<b>here');
    expect(data(out)[0]).toMatchObject({ name: title });
  });
});

describe('the page of a photo', () => {
  const address = `${origin}/media/${photo.id}`;

  it('has the photo in its structured data, with where to ask for a license', () => {
    expect(data(renderPhotoPage(ctx, photo, []))).toEqual([
      {
        '@context': 'https://schema.org',
        '@type': 'ImageObject',
        contentUrl: `${address}-1200.jpg`,
        url: address,
        width: 1200,
        height: 900,
        caption: 'In the spring of 2025',
        creator: { '@type': 'Person', name: 'Dot' },
        creditText: 'Dot',
        license: photo.licenseUrl,
        acquireLicensePage: address,
      },
    ]);
  });

  it('gives no license that is only in words', () => {
    const permission = { ...photo, license: 'Used with permission', licenseUrl: null };
    const [image] = data(renderPhotoPage(ctx, permission, []));
    expect(image).not.toHaveProperty('license');
    expect(image).toMatchObject({ acquireLicensePage: address, creditText: 'Dot' });
  });

  it.each(['waiting', 'rejected', 'hidden'] as const)('has no data for a %s photo', (status) => {
    expect(data(renderPhotoPage(ctx, { ...photo, status }, []))).toEqual([]);
  });

  it.each(['waiting', 'rejected', 'hidden'] as const)(
    'has no large preview on a page whose photo is %s',
    (status) => {
      const out = renderPage(ctx, view(diner, { mainPhoto: shown({ status }) }));
      expect(preview(out)).toEqual([...BASIC, 'twitter:card']);
      expect(meta(out)['twitter:card']).toBe('summary');
      expect(out).not.toContain('ImageObject');
    },
  );
});
