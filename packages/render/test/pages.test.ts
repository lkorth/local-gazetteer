import type { PageSummary } from '@local-gazetteer/core';
import { renderMarkdown } from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import {
  formatDate,
  renderHome,
  renderArea,
  renderAreaIndex,
  renderEventCategory,
  renderGroup,
  renderNotFound,
  renderPage,
  renderPlaceType,
  renderPlaceTypeIndex,
  renderOffline,
  renderRecent,
  renderTag,
  renderTagIndex,
} from '../src/index.js';
import { ctx, diner, question, recent, summaries, oldTown } from './fixtures.js';

const view = {
  page: diner,
  bodyHtml: '<p>Try the <a href="/elm-park" class="wikilink">park</a> after.</p>',
  hasText: true,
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
      // Data, which a browser never runs.
      '<script type="application/ld+json">',
      '<script type="module" src="/assets/reader-0123abcd.js">',
    ]);
    expect(out).toContain(
      '<script type="module" src="/assets/reader-0123abcd.js"></script>\n</head>',
    );
    const noBuild = { ...ctx, assets: { stylesheets: ctx.assets.stylesheets } };
    expect(renderPage(noBuild, view)).not.toMatch(/<script (?!type="application\/ld\+json")/i);
  });

  it('links the icons and gives the color of the header, only when the build has them', () => {
    const out = renderPage(ctx, view);
    expect(out).toContain('<link rel="icon" href="/favicon.ico" sizes="32x32">');
    expect(out).toContain(
      '<link rel="icon" href="/assets/icon-0123abcd.svg" type="image/svg+xml">',
    );
    expect(out).toContain(
      '<link rel="apple-touch-icon" href="/assets/apple-touch-icon-0123abcd.png">',
    );
    expect(out).toContain(
      '<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">',
    );
    expect(out).toContain(
      '<meta name="theme-color" content="#1a221e" media="(prefers-color-scheme: dark)">',
    );
    const noBuild = { ...ctx, assets: { stylesheets: ctx.assets.stylesheets } };
    expect(renderPage(noBuild, view)).not.toMatch(/rel="icon"|apple-touch-icon|theme-color/);
  });

  const logo = { src: '/assets/logo-0123abcd.svg', width: 100, height: 100, replacesName: false };
  const withLogo = (more: object) =>
    renderPage({ ...ctx, assets: { ...ctx.assets, logo: { ...logo, ...more } } }, view);

  it('shows the logo next to the name, with an empty alt', () => {
    expect(withLogo({})).toContain(
      '<a class="site-name" href="/"><img class="site-logo" src="/assets/logo-0123abcd.svg" alt="" width="100" height="100"> <span>The Anytown Gazetteer</span></a>',
    );
  });

  it('shows a logo that has the name in place of it, with the name as its alt', () => {
    expect(withLogo({ replacesName: true })).toContain(
      '<a class="site-name" href="/"><img class="site-logo" src="/assets/logo-0123abcd.svg" alt="The Anytown Gazetteer" width="100" height="100"></a>',
    );
  });

  it('offers the dark logo to a reader in dark mode', () => {
    expect(withLogo({ dark: '/assets/logo-dark-0123abcd.svg' })).toContain(
      '<a class="site-name" href="/"><picture><source media="(prefers-color-scheme: dark)" srcset="/assets/logo-dark-0123abcd.svg"><img class="site-logo" src="/assets/logo-0123abcd.svg" alt="" width="100" height="100"></picture> <span>The Anytown Gazetteer</span></a>',
    );
  });

  it('leaves out a theme color that is empty', () => {
    const assets = { ...ctx.assets, themeColor: { light: '', dark: '#1a221e' } };
    const out = renderPage({ ...ctx, assets }, view);
    expect(out.match(/<meta name="theme-color"[^>]*>/g)).toEqual([
      '<meta name="theme-color" content="#1a221e" media="(prefers-color-scheme: dark)">',
    ]);
  });

  it('escapes frontmatter values but keeps sanitized body HTML', () => {
    const out = renderPage(ctx, {
      ...view,
      page: { ...diner, title: '<img src=x onerror=alert(1)>' },
    });
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(out).toContain('<a href="/elm-park" class="wikilink">park</a>');
  });

  it('puts the location, tags and backlinks beside the text, before the edit bar', () => {
    const out = renderPage(ctx, view);
    const order = ['class="page-main"', 'class="page-side"', 'Where it is', 'class="page-edit"'];
    const found = order.map((part) => out.indexOf(part));
    expect(found).not.toContain(-1);
    expect(found).toEqual([...found].sort((a, b) => a - b));
  });

  it('shows the address above the map link, escaped, or on its own', () => {
    const address = { street: '112 <Hill> Street' };
    const out = renderPage(ctx, { ...view, page: { ...diner, address } });
    expect(out).toContain('<p class="page-address">112 &lt;Hill&gt; Street<br>Anytown</p>');
    expect(out.indexOf('page-address')).toBeLessThan(out.indexOf('data-maps-link'));
    expect(out).toMatch(/<a [^>]*class="external-link" target="_blank" data-maps-link /);
    const alone = renderPage(ctx, { ...view, page: { ...diner, address, location: undefined } });
    expect(alone).toContain('page-address');
    expect(alone).not.toContain('data-maps-link');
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
    const out = renderPage(ctx, { page: bare, bodyHtml: '', hasText: false, backlinks: [] });
    expect(out).not.toContain('page-side');
    expect(out).not.toContain('page-location');
    expect(out).not.toContain('tag-list');
    expect(out).not.toContain('backlinks');
    expect(out).not.toContain('name="description"');
  });

  it('shows the summary only when there is no text, and describes the page with it either way', () => {
    const lead = '<p class="page-summary">Pancakes &amp; coffee since 1952.</p>';
    const description = '<meta name="description" content="Pancakes &amp; coffee since 1952.">';
    const full = renderPage(ctx, view);
    expect(full).not.toContain('page-summary');
    expect(full).toContain(description);
    // JSON-LD keeps it too.
    expect(full).toContain('"description":"Pancakes & coffee since 1952."');
    const empty = renderPage(ctx, { ...view, bodyHtml: '', hasText: false });
    expect(empty).toContain(lead);
    expect(empty).toContain(description);
  });

  it('shows nothing from other pages or from readers on the privacy page', () => {
    const questions = { questions: [question], total: 7 };
    const full = { ...view, questions };
    const { slug } = view.page;
    const privacy = (privacyPage: { slug: string }) => {
      const config = { ...ctx.config, site: { ...ctx.config.site, privacyPage } };
      return renderPage({ ...ctx, config }, full);
    };
    const own = privacy({ slug });
    expect(own).toContain(view.bodyHtml);
    expect(own).not.toMatch(/Pages that link here|Open questions|All 7 open|page-questions/);
    expect(own).toContain('Ask a question about this page</a>');
    const other = privacy({ slug: 'privacy' });
    expect(other).toContain('Pages that link here');
    expect(other).toContain('Open questions');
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
    // The home page says what the site is even then.
    expect(renderHome(bare, { recent: [], pages: [] })).toContain('name="description"');
    const out = renderArea(bare, { area: { slug: 'riverside', name: 'Riverside' }, pages: [] });
    expect(out).not.toContain('name="description"');
    expect(renderAreaIndex(bare, [])).toContain('No neighborhoods yet.');
  });

  it('shows the content license in the footer only when configured', () => {
    expect(renderRecent(ctx, [])).toContain(
      '<a href="https://creativecommons.org/licenses/by-sa/4.0/" rel="license noopener" class="external-link" target="_blank">CC BY-SA 4.0<span class="visually-hidden"> (opens in a new tab)</span></a>.</p>',
    );
    const unlicensed = {
      ...ctx,
      config: { ...ctx.config, site: { ...ctx.config.site, contentLicense: undefined } },
    };
    expect(renderRecent(unlicensed, [])).not.toContain('rel="license');
  });

  it('opens a license on this site in the same tab', () => {
    const contentLicense = { name: 'Our terms', url: `${ctx.config.site.origin}/terms` };
    const config = { ...ctx.config, site: { ...ctx.config.site, contentLicense } };
    expect(renderRecent({ ...ctx, config }, [])).toContain(
      '<a href="https://anytown.example/terms" rel="license">Our terms</a>.</p>',
    );
  });

  it('links to the writing guide in the footer only when configured', () => {
    const footer = (site: Partial<typeof ctx.config.site>) => {
      const config = { ...ctx.config, site: { ...ctx.config.site, ...site } };
      const out = renderPage({ ...ctx, config }, view);
      return out.slice(out.indexOf('<footer'));
    };
    const slug = 'house-rules';
    expect(footer({})).not.toContain('Writing guide');
    expect(footer({ writingGuide: { slug } })).toContain(
      '<a href="/edit">Add a page</a> <a href="/house-rules">Writing guide</a></p>\n</footer>',
    );
    const named = { writingGuide: { slug, label: 'Rules & tips' }, contentLicense: undefined };
    expect(footer(named)).toContain('<a href="/house-rules">Rules &amp; tips</a></p>');
    // On the guide itself, the link says that it is this page.
    expect(footer({ writingGuide: { slug: view.page.slug } })).toContain('aria-current="page"');
    // A path below the guide has no page, and it is no part of the guide.
    const site = { ...ctx.config.site, writingGuide: { slug } };
    const missing = renderNotFound({ ...ctx, config: { ...ctx.config, site } }, `/${slug}/x`);
    expect(missing).toContain('<a href="/house-rules">Writing guide</a>');
    expect(missing).not.toContain('aria-current');
  });

  it('says in the footer who writes the site, in the words of the site or not at all', () => {
    const footer = (footerText?: string | false) => {
      const site = { ...ctx.config.site, ...(footerText !== undefined && { footerText }) };
      const out = renderNotFound({ ...ctx, config: { ...ctx.config, site } }, '/recent');
      return out.slice(out.indexOf('<footer'));
    };
    const start = '<footer class="site-footer">\n';
    expect(footer()).toContain(
      `${start}<p>The Anytown Gazetteer is written by people who live in the Village of Anytown.</p>\n<p>Text is`,
    );
    const own = footer('Made by <b>us</b> & *friends*.');
    expect(own).toContain(
      `${start}<p>Made by &lt;b&gt;us&lt;/b&gt; &amp; *friends*.</p>\n<p>Text is`,
    );
    expect(own).not.toContain('people who live in');
    expect(footer(false)).toContain(`${start}<p>Text is`);
  });

  it('links to the privacy page in the footer, after the writing guide', () => {
    const footer = (site: Partial<typeof ctx.config.site>, path = '/recent') => {
      const config = { ...ctx.config, site: { ...ctx.config.site, ...site } };
      const out = renderNotFound({ ...ctx, config }, path);
      return out.slice(out.indexOf('<footer'));
    };
    expect(footer({})).not.toContain('Privacy');
    expect(footer({ privacyPage: { slug: 'your-data' } })).toContain(
      '<a href="/edit">Add a page</a> <a href="/your-data">Privacy Policy</a></p>',
    );
    const both = {
      writingGuide: { slug: 'house-rules' },
      privacyPage: { slug: 'your-data', label: 'You & us' },
    };
    expect(footer(both)).toContain(
      '<a href="/house-rules">Writing guide</a> <a href="/your-data">You &amp; us</a></p>',
    );
    expect(footer(both, '/your-data')).toContain('<a href="/your-data" aria-current="page">');
  });

  it('marks the part of the site that a page is in', () => {
    expect(renderAreaIndex(ctx, summaries)).toContain('<a href="/areas" aria-current="page">');
    const area = { slug: 'old-town', name: 'Old Town' };
    expect(renderArea(ctx, { area, pages: [] })).toContain('<a href="/areas" aria-current="true">');
    expect(renderPage(ctx, view)).not.toContain('aria-current');
  });

  const LINK = '<a href="/edit">Add a page</a>';

  it('links to the form for a new page in the footer of every page, and not in the header', () => {
    const site = { ...ctx.config.site, contentLicense: undefined };
    const unlicensed = { ...ctx, config: { ...ctx.config, site } };
    for (const out of [renderPage(ctx, view), renderRecent(unlicensed, [])]) {
      expect(out.slice(out.indexOf('<footer'))).toContain(`<p class="footer-links">${LINK}</p>`);
      expect(out.split(LINK)).toHaveLength(2);
    }
  });

  it('asks for what is missing below the lists of places and areas, also when they are empty', () => {
    const line = `<p class="hint">Something missing? ${LINK}</p>`;
    const area = { slug: 'old-town', name: 'Old Town' };
    const placeType = ctx.vocabulary.placeTypes.find((t) => t.slug === 'park')!;
    const group = ctx.vocabulary.groups.find((g) => g.slug === placeType.group)!;
    for (const pages of [summaries, []])
      for (const out of [
        renderAreaIndex(ctx, pages),
        renderArea(ctx, { area, pages }),
        renderPlaceTypeIndex(ctx, pages),
        renderGroup(ctx, { group, pages }),
        renderPlaceType(ctx, { placeType, pages }),
      ]) {
        expect(out).toContain(line);
        // Only the footer and, on some pages, the way to a description come after it.
        expect(out.indexOf(line)).toBeGreaterThan(
          Math.max(out.lastIndexOf('<ul'), out.lastIndexOf('class="empty"')),
        );
      }
    for (const out of [renderHome(ctx, { recent, pages: summaries }), renderTagIndex(ctx, [])])
      expect(out).not.toContain('Something missing?');
  });

  it('home uses the description as its heading, or else the name of the site', () => {
    const { site } = ctx.config;
    const home = (description?: string) =>
      renderHome(
        { ...ctx, config: { ...ctx.config, site: { ...site, description } } },
        { recent: [], pages: [] },
      );
    expect(home('A guide.')).toContain('<h1>A guide.</h1>');
    expect(home()).toContain(`<h1>${site.name}</h1>`);
  });

  it('home handles an empty site', () => {
    expect(renderHome(ctx, { recent: [], pages: [] })).toContain('No changes yet.');
  });

  it('the page for no connection links to itself and leaves the list to the script', () => {
    const out = renderOffline(ctx);
    // It shows at the address of another page, so an empty link opens that page again.
    expect(out).toContain('<a class="button" href="">Try again</a>');
    expect(out).toContain('<section data-saved-pages hidden>');
    expect(out).toContain('<meta name="robots" content="noindex">');
  });

  it('recent changes page lists revisions in the order given', () => {
    const out = renderRecent(ctx, recent);
    expect(out.indexOf('Elm Park')).toBeLessThan(out.indexOf('Lucky&#39;s Diner'));
  });

  it('recent changes page leads from each row to what that edit changed', () => {
    const out = renderRecent(ctx, recent);
    expect(out).toContain(
      '<a class="change-link" href="/edit/luckys-diner/revisions/rev-1">See what changed<span class="visually-hidden"> on Lucky&#39;s Diner</span></a>',
    );
    expect(out).toContain('href="/edit/elm-park/revisions/rev-2"');
    // The short list on the home page stays as it is.
    expect(renderHome(ctx, { recent, pages: summaries })).not.toContain('/revisions/');
  });

  it('recent changes page has a heading for each day in the time zone of the locality', () => {
    const at = (revisionId: string, createdAt: string) => ({
      ...recent[0]!,
      revisionId,
      createdAt,
    });
    // In Anytown, the first two are on March 15, though one is on March 16 in UTC.
    const out = renderRecent(ctx, [
      at('c', '2026-03-16T01:00:00.000Z'),
      at('b', '2026-03-15T18:30:00.000Z'),
      at('a', '2026-03-15T04:00:00.000Z'),
    ]);
    expect([...out.matchAll(/<h2>(.*?)<\/h2>/g)].map((m) => m[1])).toEqual([
      'March 15, 2026',
      'March 14, 2026',
    ]);
    expect(out.indexOf('revisions/b')).toBeLessThan(out.indexOf('March 14, 2026'));
    expect(out.indexOf('March 14, 2026')).toBeLessThan(out.indexOf('revisions/a'));
    // The heading has the date, so a row has the time of day.
    expect(out).toContain('data-relative>8:00 PM</time>');
    expect(out).not.toContain('Today');
    expect(renderRecent(ctx, [])).not.toContain('<h2>');
  });

  it("area index shows page counts and each area's summary, for areas in use", () => {
    const out = renderAreaIndex(ctx, summaries);
    const unused = renderAreaIndex(ctx, [diner]);
    expect(unused).toContain('/areas/old-town');
    expect(unused).not.toContain('/areas/riverside');
    expect(out).toContain(
      '<a href="/areas/old-town">Old Town</a> <span class="count">1 pages</span><p>The streets around the square, laid out first.</p>',
    );
    expect(out).toContain(
      '<a href="/areas/riverside">Riverside</a> <span class="count">1 pages</span></li>',
    );
  });

  it('area page without a description page still lists its pages, sorted by title', () => {
    const area = { slug: 'old-town', name: 'Old Town' };
    const out = renderArea(ctx, { area, pages: [summaries[1]!, summaries[0]!] });
    expect(out.indexOf('Elm Park')).toBeLessThan(out.indexOf('Lucky&#39;s Diner'));
    expect(out).not.toContain('page-summary');
    expect(out).not.toContain('page-body');
  });

  it('lists the places that have closed last, under their own heading, and still counts them', () => {
    const area = { slug: 'old-town', name: 'Old Town' };
    const bijou = { ...diner, slug: 'bijou', title: 'Bijou', former: true as const };
    const pages = [bijou, diner, { ...diner, slug: 'zoo', title: 'Zoo' }];
    const { groups, placeTypes, tags } = ctx.vocabulary;
    for (const out of [
      renderArea(ctx, { area, pages }),
      renderGroup(ctx, { group: groups[0]!, pages }),
      renderPlaceType(ctx, { placeType: placeTypes[0]!, pages }),
      renderTag(ctx, { tag: tags[0]!, pages }),
    ]) {
      const order = ['href="/luckys-diner"', 'href="/zoo"', '<h3>No longer here</h3>', '/bijou"'];
      const places = order.map((text) => out.indexOf(text));
      expect(places).not.toContain(-1);
      expect(places).toEqual([...places].sort((a, b) => a - b));
      // Its row has the symbol column of the others.
      expect(out).toMatch(
        /<h3>No longer here<\/h3>\n<ul class="card-list"><li class="has-symbol">/,
      );
    }
    expect(renderArea(ctx, { area, pages: [diner] })).not.toContain('No longer here');
    const all = renderArea(ctx, { area, pages: [bijou] });
    expect(all).toContain('</h2>\n<h3>No longer here</h3>');
    expect(all).not.toContain('No pages yet');
    expect(renderPlaceTypeIndex(ctx, pages)).toContain('Restaurants</a> <span class="count">3<');
  });

  it('lists an event series that has ended under words that fit an event', () => {
    const area = { slug: 'old-town', name: 'Old Town' };
    const series = { ...diner, placeType: undefined, type: 'event-series' as const };
    const race = { ...series, slug: 'race', title: 'Bathtub Race', former: true as const };
    const market = { ...series, slug: 'market', title: 'Market' };
    const bijou = { ...diner, slug: 'bijou', title: 'Bijou', former: true as const };
    const headings = (out: string) => [...out.matchAll(/<h3>(.*?)<\/h3>/g)].map(([, text]) => text);

    const category = ctx.vocabulary.eventCategories[0]!;
    const events = renderEventCategory(ctx, { category, pages: [race, market] });
    expect(headings(events)).toEqual(['No longer taking place']);
    expect(events).toMatch(/href="\/market"[^]*<h3>No longer taking place<\/h3>[^]*href="\/race"/);

    const mixed = renderArea(ctx, { area, pages: [race, bijou, market] });
    expect(headings(mixed)).toEqual(['No longer here', 'No longer taking place']);
    expect(mixed).toMatch(
      /href="\/market"[^]*No longer here[^]*href="\/bijou"[^]*No longer taking place[^]*href="\/race"/,
    );
    expect(headings(renderArea(ctx, { area, pages: [market] }))).toEqual([]);
  });

  it('says next to the type that a place has closed, also without a type', () => {
    const show = (page: Partial<typeof diner>) =>
      renderPage(ctx, { page: { ...diner, ...page }, bodyHtml: '', hasText: false, backlinks: [] });
    const badge = '<span class="badge">Former</span>';
    expect(show({ former: true })).toContain(`Restaurant</a> ${badge}`);
    expect(show({ former: true, placeType: undefined })).toContain(badge);
    expect(show({})).not.toContain('Former');
    const ended = show({ type: 'event-series', placeType: undefined, former: true });
    expect(ended).toContain('<span class="badge">Ended</span>');
    const festival = {
      type: 'event-series' as const,
      placeType: undefined,
      eventCategories: ['festival'],
    };
    expect(show({ ...festival, former: true })).toContain(
      '<a href="/events/festival">Festival</a></span> <span class="badge">Ended</span>',
    );
    expect(ended).not.toContain('Former');
  });

  it('area page shows the text of its description page above the listing', async () => {
    const area = { slug: 'old-town', name: 'Old Town' };
    const out = renderArea(ctx, {
      area,
      pages: [diner],
      page: {
        page: oldTown,
        bodyHtml: '<p>Laid out in 1871.</p>',
        hasText: true,
        backlinks: [{ slug: 'elm-park', title: 'Elm Park' }],
      },
    });
    await expect(out).toMatchFileSnapshot('./golden/area.html');
    expect(out.indexOf('Laid out in 1871.')).toBeLessThan(out.indexOf('Pages in Old Town'));
    expect(out.indexOf('Pages in Old Town')).toBeLessThan(out.indexOf('Pages that link here'));
  });

  it('links to a description page go to the listing of its entry', () => {
    const out = renderRecent(ctx, [{ ...recent[0]!, slug: 'areas/old-town', title: 'Old Town' }]);
    expect(out).toContain('<a href="/areas/old-town">Old Town</a>');
    const backlinks = [
      { slug: 'areas/old-town', title: 'Old Town' },
      { slug: 'types/park', title: 'Park' },
    ];
    const page = renderPage(ctx, { ...view, backlinks });
    expect(page).toContain('<li><a href="/areas/old-town">Old Town</a></li>');
    expect(page).toContain('<li><a href="/types/park">Park</a></li>');
  });

  it('uses the configured area path and labels', () => {
    const wards = {
      ...ctx,
      config: { ...ctx.config, areaPath: 'wards', labels: { area: 'Ward', areas: 'Wards' } },
    };
    const home = renderHome(wards, { recent: [], pages: summaries });
    expect(home).toContain('<a href="/wards">Wards</a>');
    expect(home).toContain('<a href="/wards/old-town">Old Town</a>');
    expect(home).toContain('Browse by place type or ward.');
    expect(renderPage(wards, view)).toContain('in <a href="/wards/old-town">Old Town</a>');
  });

  it('uses the short label of the areas in the menu only', () => {
    const labels = { area: 'Ward', areas: 'Electoral wards', areasMenu: 'Wards' };
    const wards = { ...ctx, config: { ...ctx.config, areaPath: 'wards', labels } };
    const home = renderHome(wards, { recent: [], pages: summaries });
    expect(home).toContain('<a href="/wards">Wards</a>');
    expect(home).toContain('<h2>Electoral wards</h2>');
    const index = renderAreaIndex(wards, summaries);
    expect(index).toContain('<a href="/wards" aria-current="page">Wards</a>');
    expect(index).toContain('<h1>Electoral wards</h1>');
    expect(index).toContain('<title>Electoral wards ·');
  });

  it('says "Recent" in the menu and "Recent changes" on the page', () => {
    const out = renderRecent(ctx, recent);
    expect(out).toContain('<a href="/recent" aria-current="page">Recent</a>');
    expect(out).toContain('<h1>Recent changes</h1>');
    expect(out).toContain('<title>Recent changes ·');
  });

  it('leaves areas out of the navigation and home page when the site has none', () => {
    const none = { ...ctx, vocabulary: { ...ctx.vocabulary, areas: [] } };
    const home = renderHome(none, { recent: [], pages: [] });
    expect(home).not.toContain('Neighborhoods');
    expect(home).not.toContain('/areas');
    expect(home).toContain('Browse by place type.');
  });

  it('leaves areas with no pages and no description off the home page', () => {
    const home = renderHome(ctx, { recent: [], pages: [diner] });
    expect(home).toContain('<a href="/areas/old-town">Old Town</a>');
    expect(home).not.toContain('/areas/riverside');
  });

  it('lists the place types under their groups, with counts and plural names', () => {
    const out = renderPlaceTypeIndex(ctx, summaries);
    expect(out).toContain(
      '<h2><a href="/types/food-and-drink">Food and drink</a> <span class="count">1</span></h2>',
    );
    expect(out).toContain(
      '<a href="/types/restaurant">Restaurants</a> <span class="count">1</span></li>',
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
    const out = renderGroup(ctx, { group, pages: [diner] });
    expect(out).toContain('<h1>Food and drink</h1>');
    expect(out).toContain('<a href="/luckys-diner">');
    expect(out).not.toContain('/types/restaurant');
    const bistro = { slug: 'bistro', name: 'Bistro', group: group.slug, terms: [] };
    const wider = {
      ...ctx,
      vocabulary: { ...ctx.vocabulary, placeTypes: [...ctx.vocabulary.placeTypes, bistro] },
    };
    const both = renderGroup(wider, {
      group,
      pages: [diner, { ...diner, slug: 'chez-x', placeType: 'bistro' }],
    });
    expect(both).toContain(
      '<a href="/types/restaurant">Restaurants</a> <span class="count">1</span>',
    );
    expect(both).toContain('<a href="/types/bistro">Bistros</a> <span class="count">1</span>');
  });

  it('a place type page uses the plural name and links its group', () => {
    const park = ctx.vocabulary.placeTypes[1]!;
    const out = renderPlaceType(ctx, { placeType: park, pages: [] });
    expect(out).toContain('<h1>Parks</h1>');
    expect(out).toContain(
      '<a href="/types">Places</a> › <a href="/types/parks-and-outdoors">Parks and outdoors</a>',
    );
  });

  it('shows the text of a description page above a group or place type listing', async () => {
    const park = ctx.vocabulary.placeTypes[1]!;
    const description = {
      page: { ...oldTown, slug: 'types/park', title: 'Park', tags: [], summary: 'Green spaces.' },
      bodyHtml: '<p>Most parks close at dusk.</p>',
      hasText: true,
      backlinks: [],
    };
    const out = renderPlaceType(ctx, { placeType: park, pages: [], page: description });
    await expect(out).toMatchFileSnapshot('./golden/place-type.html');
    expect(out).toContain('<meta name="description" content="Green spaces.">');
    expect(out.indexOf('Most parks close at dusk.')).toBeLessThan(out.indexOf('No pages yet.'));
    expect(out).toMatch(/href="\/edit\/types\/park">.*Edit this page<\/a>/);
    const group = ctx.vocabulary.groups[0]!;
    const groupPage = {
      ...description,
      page: { ...description.page, slug: 'types/food-and-drink' },
    };
    expect(renderGroup(ctx, { group, pages: [diner], page: groupPage })).toContain(
      'Most parks close at dusk.',
    );
  });

  it('shows the summary of a description page only when it has no text', () => {
    const { vocabulary } = ctx;
    const lead = `<p class="page-summary">${oldTown.summary}</p>`;
    const described = (hasText: boolean) => {
      const page = { page: oldTown, bodyHtml: '', hasText, backlinks: [] };
      return {
        area: renderArea(ctx, { area: vocabulary.areas[0]!, pages: [], page }),
        group: renderGroup(ctx, { group: vocabulary.groups[0]!, pages: [], page }),
        placeType: renderPlaceType(ctx, {
          placeType: vocabulary.placeTypes[0]!,
          pages: [],
          page,
        }),
        category: renderEventCategory(ctx, {
          category: { slug: 'festivals', name: 'Festival' },
          pages: [],
          page,
        }),
        tag: renderTag(ctx, { tag: { slug: 'dogs', name: 'dogs' }, pages: [], page }),
      };
    };
    for (const [kind, out] of Object.entries(described(false))) expect(out, kind).toContain(lead);
    for (const [kind, out] of Object.entries(described(true))) {
      expect(out, kind).not.toContain('page-summary');
      expect(out, kind).toContain(`<meta name="description" content="${oldTown.summary}">`);
    }
  });

  it('lists a place type with a description page in the index and on the home page', () => {
    const described = { ...summaries[2]!, slug: 'types/park', title: 'Park' };
    const out = renderPlaceTypeIndex(ctx, [diner, described]);
    expect(out).toContain(
      '<a href="/types/park">Parks</a> <span class="count">0</span><p>The streets around the square, laid out first.</p></li>',
    );
    expect(out).toContain('/types/parks-and-outdoors');
    const home = renderHome(ctx, { recent: [], pages: [diner, described] });
    expect(home).toContain('<a href="/types/parks-and-outdoors">Parks and outdoors</a>');
  });

  it('offers to write a description on a listing that has none', () => {
    const area = { slug: 'old-town', name: 'Old Town' };
    expect(renderArea(ctx, { area, pages: [diner] })).toMatch(
      /href="\/edit\/areas\/old-town">.*Write a description<\/a>/,
    );
    const park = ctx.vocabulary.placeTypes[1]!;
    expect(renderPlaceType(ctx, { placeType: park, pages: [] })).toMatch(
      /href="\/edit\/types\/park">.*Write a description<\/a>/,
    );
    const group = ctx.vocabulary.groups[0]!;
    const out = renderGroup(ctx, { group, pages: [diner] });
    expect(out).toMatch(/href="\/edit\/types\/food-and-drink">.*Write a description<\/a>/);
    expect(out).not.toContain('Edit this page');
  });

  it('links a described place type from its group, even with no places', () => {
    const group = ctx.vocabulary.groups[1]!;
    const bench = { slug: 'bench', name: 'Bench', plural: 'Benches', group: group.slug, terms: [] };
    const wider = {
      ...ctx,
      vocabulary: { ...ctx.vocabulary, placeTypes: [...ctx.vocabulary.placeTypes, bench] },
    };
    const parkText = { ...summaries[2]!, slug: 'types/park', title: 'Park' };
    const out = renderGroup(wider, {
      group,
      pages: [{ ...diner, slug: 'a-bench', placeType: 'bench' }],
      descriptions: [parkText],
    });
    expect(out).toContain('<a href="/types/park">Parks</a> <span class="count">0</span>');
    expect(out).toContain('<a href="/types/bench">Benches</a> <span class="count">1</span>');
    expect(out).not.toContain('The streets around the square');
  });

  it('shows the location of a place type description', () => {
    const park = ctx.vocabulary.placeTypes[1]!;
    const page = { ...oldTown, slug: 'types/park', location: { lat: 40.01, lng: -100.01 } };
    const out = renderPlaceType(ctx, {
      placeType: park,
      pages: [],
      page: { page, bodyHtml: '', hasText: false, backlinks: [] },
    });
    expect(out).toContain('40.01000, -100.01000');
  });

  it('a tag listing shows its description, its pages and a way back to the index', () => {
    const tag = { slug: 'dogs', name: 'dogs & <cats>' };
    const out = renderTag(ctx, { tag, pages: [] });
    expect(out).toContain('<h1>Tagged “dogs &amp; &lt;cats&gt;”</h1>');
    expect(out).toContain('No pages yet.');
    expect(out).toContain('<a href="/tags">Tags</a>');
    expect(out).toContain('href="/edit/tags/dogs"');
    const page = { ...oldTown, slug: 'tags/dogs', title: 'dogs', summary: 'Good ones.' };
    const described = renderTag(ctx, {
      tag,
      pages: [diner],
      page: { page, bodyHtml: '<p>Woof.</p>', hasText: true, backlinks: [] },
    });
    expect(described).toContain('<p>Woof.</p>');
    expect(described).toContain('Lucky&#39;s Diner</a>');
  });

  it('the tag index lists approved tags with pages or a description', () => {
    const dogs = { ...oldTown, slug: 'tags/dogs', title: 'dogs', summary: 'Good ones.' };
    const out = renderTagIndex(ctx, [diner, { ...dogs, tags: [] }]);
    expect(out).toContain('<a href="/tags/breakfast">breakfast</a> <span class="count">1</span>');
    expect(out).toContain('<span class="count">0</span><p>Good ones.</p>');
    expect(out).not.toContain('cash-only');
    expect(renderTagIndex(ctx, [])).toContain('No tags yet.');
  });

  it('a page shows approved tags only', () => {
    const out = renderPage(ctx, view);
    expect(out).toContain('<a href="/tags/breakfast">breakfast</a>');
    expect(out).not.toContain('cash-only');
  });

  it('not found page escapes the path', () => {
    expect(renderNotFound(ctx, '/<x>')).toContain('<code>/&lt;x&gt;</code>');
  });
});

describe('the line of facts in a list', () => {
  const { vocabulary } = ctx;
  const area = vocabulary.areas[0]!;
  const group = vocabulary.groups[0]!;
  const placeType = vocabulary.placeTypes[0]!;
  const tag = vocabulary.tags[0]!;
  const at = { ...diner, address: { street: '12 <Hill> Street' } };
  const facts = (out: string) =>
    [...out.matchAll(/<p class="result-meta">(.*?)<\/p>/g)].map((m) => m[1]);
  const lists = (page: PageSummary) => ({
    area: facts(renderArea(ctx, { area, pages: [page] })),
    tag: facts(renderTag(ctx, { tag, pages: [page] })),
    placeType: facts(renderPlaceType(ctx, { placeType, pages: [page] })),
    group: facts(renderGroup(ctx, { group, pages: [page] })),
  });

  it('leaves out what the heading says, and shows the street of an address', () => {
    expect(lists(at)).toEqual({
      area: ['Restaurant · 12 &lt;Hill&gt; Street'],
      tag: ['Restaurant · 12 &lt;Hill&gt; Street'],
      placeType: ['Old Town · 12 &lt;Hill&gt; Street'],
      group: ['Restaurant · Old Town · 12 &lt;Hill&gt; Street'],
    });
  });

  it('has no empty separator, and no line without any fact', () => {
    expect(lists({ ...diner, area: undefined })).toEqual({
      area: ['Restaurant'],
      tag: ['Restaurant'],
      placeType: [],
      group: ['Restaurant'],
    });
  });

  it('says the kind of a page without a place type, also for a description page', () => {
    const kind = (page: Partial<PageSummary>) =>
      facts(
        renderTag(ctx, { tag, pages: [{ ...summaries[3]!, type: 'history', ...page }] }),
      ).join();
    expect(kind({})).toBe('History');
    expect(kind({ type: 'place' })).toBe('Place');
    expect(kind({ type: 'description', slug: 'areas/old-town' })).toBe('Neighborhood');
    // The heading over these rows says that they are gone.
    expect(kind({ type: 'event-series', former: true })).toBe('Event series');
  });
});

describe('formatDate', () => {
  it('uses the locality time zone, not the server time zone', () => {
    // 03:00 UTC on March 16 is still March 15 in America/Chicago.
    expect(formatDate('2026-03-16T03:00:00.000Z', ctx.config)).toBe('March 15, 2026');
    expect(formatDate('2026-03-16T03:00:00.000Z', ctx.config, 'short')).toBe('Mar 15, 2026');
  });
});

describe('the times that the reader script makes relative', () => {
  it('are marked, on a page that names the time zone of the locality', () => {
    const out = renderPage(ctx, view);
    expect(out).toContain('<html lang="en-US" data-time-zone="America/Chicago">');
    expect(out).toContain(
      'Last edited <time datetime="2026-03-15T18:30:00.000Z" data-relative>March 15, 2026</time>',
    );
  });

  it('never come from the text of an author', () => {
    const source = 'Harvest Days: <time datetime="2026-09-18" data-relative>Friday</time>';
    const { html: bodyHtml } = renderMarkdown(source, { siteOrigin: ctx.config.site.origin });
    expect(bodyHtml).toContain('Harvest Days: Friday');
    expect(renderPage(ctx, { ...view, bodyHtml }).match(/data-relative/g)).toHaveLength(1);
  });
});

describe('a place with more than one place type', () => {
  const bar = { slug: 'bar', name: 'Bar', group: 'food-and-drink', terms: [] };
  const vocabulary = { ...ctx.vocabulary, placeTypes: [...ctx.vocabulary.placeTypes, bar] };
  const wide = { ...ctx, vocabulary };
  const both = { ...diner, otherPlaceTypes: ['bar', 'park'] };

  it('shows the primary type first, then links to the others', () => {
    const out = renderPage(wide, { page: both, bodyHtml: '', hasText: false, backlinks: [] });
    expect(out).toContain(
      '<a href="/types/restaurant">Restaurant</a> <span>also <a href="/types/bar">Bar</a>, <a href="/types/park">Park</a></span>',
    );
  });

  it('shows the others alone when the primary type is no longer in use', () => {
    const page = { ...both, placeType: 'gone' };
    const out = renderPage(wide, { page, bodyHtml: '', hasText: false, backlinks: [] });
    expect(out).toContain('<span><a href="/types/bar">Bar</a>');
  });

  it('counts once in each type, and once in a group that holds two of its types', () => {
    const count = (path: string) =>
      new RegExp(`href="${path}">[^<]*</a> <span class="count">([^<]*)<`).exec(
        renderPlaceTypeIndex(wide, [both]),
      )?.[1];
    for (const slug of ['restaurant', 'bar', 'park', 'food-and-drink', 'parks-and-outdoors'])
      expect(count(`/types/${slug}`), slug).toMatch(/^\(?1\b/);
  });
});
