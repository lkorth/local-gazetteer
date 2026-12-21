import { describe, expect, it } from 'vitest';
import {
  formatDate,
  renderHome,
  renderArea,
  renderAreaIndex,
  renderGroup,
  renderNotFound,
  renderPage,
  renderPlaceType,
  renderPlaceTypeIndex,
  renderRecent,
  renderTag,
} from '../src/index.js';
import { ctx, diner, recent, summaries, oldTown } from './fixtures.js';

const view = {
  page: diner,
  bodyHtml: '<p>Try the <a href="/elm-park" class="wikilink">park</a> after.</p>',
  backlinks: [{ slug: 'elm-park', title: 'Elm Park' }],
};

describe('renderPage', () => {
  it('matches the golden file', async () => {
    await expect(renderPage(ctx, view)).toMatchFileSnapshot('./golden/page.html');
  });

  it('is deterministic', () => {
    expect(renderPage(ctx, view)).toBe(renderPage(ctx, view));
  });

  it('loads only the reader script, as a module, and runs nothing inline', () => {
    const out = renderPage(ctx, view);
    expect(out.match(/<script[^>]*>/gi)).toEqual([
      '<script type="module" src="/assets/reader-0123abcd.js">',
    ]);
    expect(out).toContain(
      '<script type="module" src="/assets/reader-0123abcd.js"></script>\n</head>',
    );
    const noBuild = { ...ctx, assets: { stylesheets: ctx.assets.stylesheets } };
    expect(renderPage(noBuild, view)).not.toMatch(/<script/i);
  });

  it('escapes frontmatter values but keeps sanitized body HTML', () => {
    const out = renderPage(ctx, {
      ...view,
      page: { ...diner, title: '<img src=x onerror=alert(1)>' },
    });
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(out).toContain('<a href="/elm-park" class="wikilink">park</a>');
  });

  it('omits optional sections when the page has no data for them', () => {
    const bare = {
      ...diner,
      placeType: undefined,
      area: undefined,
      location: undefined,
      tags: [],
      summary: undefined,
    };
    const out = renderPage(ctx, { page: bare, bodyHtml: '', backlinks: [] });
    expect(out).not.toContain('page-location');
    expect(out).not.toContain('tag-list');
    expect(out).not.toContain('backlinks');
    expect(out).not.toContain('name="description"');
  });

  it('ignores a place type or area that is no longer configured', () => {
    const out = renderPage(ctx, {
      ...view,
      page: { ...diner, placeType: 'gone', area: 'gone' },
    });
    expect(out).not.toContain('/types/gone');
    expect(out).not.toContain('/areas/gone');
  });
});

describe('listing pages', () => {
  it('home lists place type counts, areas and recent changes', async () => {
    const out = renderHome(ctx, { recent, pages: summaries });
    await expect(out).toMatchFileSnapshot('./golden/home.html');
    expect(out).toContain('Added &lt;hours&gt;');
  });

  it('leaves out descriptions that are not configured', () => {
    const bare = {
      ...ctx,
      config: { ...ctx.config, site: { ...ctx.config.site, description: undefined } },
    };
    expect(renderHome(bare, { recent: [], pages: [] })).not.toContain('name="description"');
    const out = renderArea(bare, { area: { slug: 'riverside', name: 'Riverside' }, pages: [] });
    expect(out).not.toContain('name="description"');
    expect(renderAreaIndex(bare, [])).toContain('0 pages');
  });

  it('shows the content license in the footer only when configured', () => {
    expect(renderRecent(ctx, [])).toContain(
      '<a rel="license" href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>',
    );
    const unlicensed = {
      ...ctx,
      config: { ...ctx.config, site: { ...ctx.config.site, contentLicense: undefined } },
    };
    expect(renderRecent(unlicensed, [])).not.toContain('rel="license"');
  });

  it('home handles an empty site', () => {
    expect(renderHome(ctx, { recent: [], pages: [] })).toContain('No changes yet.');
  });

  it('recent changes page lists revisions in the order given', () => {
    const out = renderRecent(ctx, recent);
    expect(out.indexOf('Elm Park')).toBeLessThan(out.indexOf('Lucky&#39;s Diner'));
  });

  it("area index shows page counts and each area page's summary", () => {
    const out = renderAreaIndex(ctx, summaries);
    expect(out).toContain(
      '<a href="/areas/old-town">Old Town</a> <span class="count">1 pages</span><p>The streets around the square, laid out first.</p>',
    );
    expect(out).toContain(
      '<a href="/areas/riverside">Riverside</a> <span class="count">1 pages</span></li>',
    );
  });

  it('area page without a wiki page still lists its pages, sorted by title', () => {
    const area = { slug: 'old-town', name: 'Old Town' };
    const out = renderArea(ctx, { area, pages: [summaries[1]!, summaries[0]!] });
    expect(out.indexOf('Elm Park')).toBeLessThan(out.indexOf('Lucky&#39;s Diner'));
    expect(out).not.toContain('page-summary');
    expect(out).not.toContain('page-body');
  });

  it('area page shows the text of its wiki page above the listing', async () => {
    const area = { slug: 'old-town', name: 'Old Town' };
    const out = renderArea(ctx, {
      area,
      pages: [diner],
      page: {
        page: oldTown,
        bodyHtml: '<p>Laid out in 1871.</p>',
        backlinks: [{ slug: 'elm-park', title: 'Elm Park' }],
      },
    });
    await expect(out).toMatchFileSnapshot('./golden/area.html');
    expect(out).toContain('The streets around the square, laid out first.');
    expect(out.indexOf('Laid out in 1871.')).toBeLessThan(out.indexOf('Pages in Old Town'));
    expect(out.indexOf('Pages in Old Town')).toBeLessThan(out.indexOf('Pages that link here'));
  });

  it("links to an area's page go to the area", () => {
    const out = renderRecent(ctx, [{ ...recent[0]!, slug: 'old-town', title: 'Old Town' }]);
    expect(out).toContain('<a href="/areas/old-town">Old Town</a>');
    const page = renderPage(ctx, { ...view, backlinks: [{ slug: 'old-town', title: 'Old Town' }] });
    expect(page).toContain('<li><a href="/areas/old-town">Old Town</a></li>');
  });

  it('uses the configured area path and labels', () => {
    const wards = {
      ...ctx,
      config: { ...ctx.config, areaPath: 'wards', labels: { area: 'Ward', areas: 'Wards' } },
    };
    const home = renderHome(wards, { recent: [], pages: [] });
    expect(home).toContain('<a href="/wards">Wards</a>');
    expect(home).toContain('<a href="/wards/old-town">Old Town</a>');
    expect(home).toContain('Browse by place type or ward below.');
    expect(renderPage(wards, view)).toContain('in <a href="/wards/old-town">Old Town</a>');
  });

  it('leaves areas out of the navigation and home page when none are configured', () => {
    const none = { ...ctx, config: { ...ctx.config, areas: [] } };
    const home = renderHome(none, { recent: [], pages: [] });
    expect(home).not.toContain('Neighborhoods');
    expect(home).not.toContain('/areas');
    expect(home).toContain('Browse by place type below.');
  });

  it('lists the place types under their groups, with counts and plural names', () => {
    const out = renderPlaceTypeIndex(ctx, summaries);
    expect(out).toContain(
      '<h2><a href="/types/food-and-drink">Food and drink</a> <span class="count">1</span></h2>',
    );
    expect(out).toContain(
      '<li><a href="/types/restaurant">Restaurants</a> <span class="count">1</span></li>',
    );
    expect(out.indexOf('/types/food-and-drink')).toBeLessThan(
      out.indexOf('/types/parks-and-outdoors'),
    );
  });

  it('leaves groups and place types without places out of the index and home page', () => {
    const onlyDiner = [diner];
    const index = renderPlaceTypeIndex(ctx, onlyDiner);
    const home = renderHome(ctx, { recent: [], pages: onlyDiner });
    for (const out of [index, home]) {
      expect(out).toContain('/types/food-and-drink');
      expect(out).not.toContain('/types/parks-and-outdoors');
    }
    expect(renderPlaceTypeIndex(ctx, [])).toContain('No places yet.');
    expect(renderHome(ctx, { recent: [], pages: [] })).toContain('No places yet.');
  });

  it('a page counts under no group when its place type is not in the vocabulary', () => {
    const retired = { ...diner, placeType: 'retired-type' };
    expect(renderPlaceTypeIndex(ctx, [retired])).toContain('No places yet.');
    expect(
      renderPage(ctx, { ...view, page: { ...diner, placeType: 'retired-type' } }),
    ).not.toContain('/types/');
  });

  it('a group lists its places, and links its place types when it has more than one', () => {
    const group = ctx.vocabulary.groups[0]!;
    const out = renderGroup(ctx, group, [diner]);
    expect(out).toContain('<h1>Food and drink</h1>');
    expect(out).toContain('<a href="/luckys-diner">');
    expect(out).not.toContain('/types/restaurant');
    const bistro = { slug: 'bistro', name: 'Bistro', group: group.slug, terms: [] };
    const wider = {
      ...ctx,
      vocabulary: { ...ctx.vocabulary, placeTypes: [...ctx.vocabulary.placeTypes, bistro] },
    };
    const both = renderGroup(wider, group, [
      diner,
      { ...diner, slug: 'chez-x', placeType: 'bistro' },
    ]);
    expect(both).toContain(
      '<a href="/types/restaurant">Restaurants</a> <span class="count">1</span>',
    );
    expect(both).toContain('<a href="/types/bistro">Bistros</a> <span class="count">1</span>');
  });

  it('a place type page uses the plural name and links its group', () => {
    const park = ctx.vocabulary.placeTypes[1]!;
    const out = renderPlaceType(ctx, park, []);
    expect(out).toContain('<h1>Parks</h1>');
    expect(out).toContain(
      '<a href="/types">Places</a> › <a href="/types/parks-and-outdoors">Parks and outdoors</a>',
    );
  });

  it('tag and empty listings render', () => {
    const out = renderTag(ctx, 'fair', []);
    expect(out).toContain('Tagged “fair”');
    expect(out).toContain('No pages yet.');
  });

  it('not found page escapes the path', () => {
    expect(renderNotFound(ctx, '/<x>')).toContain('<code>/&lt;x&gt;</code>');
  });
});

describe('formatDate', () => {
  it('uses the locality time zone, not the server time zone', () => {
    // 03:00 UTC on March 16 is still March 15 in America/Chicago.
    expect(formatDate('2026-03-16T03:00:00.000Z', ctx.config)).toBe('March 15, 2026');
  });
});
