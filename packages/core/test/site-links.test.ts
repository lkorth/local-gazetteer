import { describe, expect, it } from 'vitest';
import {
  linkWarnings,
  linkedEntries,
  pagesOfSectionLinks,
  renderMarkdown,
  routesFor,
} from '../src/index.js';
import { testConfig, testVocabulary } from '../src/testing/index.js';

const config = { ...testConfig, areaPath: 'wards', formerAreaPaths: ['districts'] };

function warnings(
  markdown: string,
  site = config,
  sectionsOf?: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const routes = routesFor(site);
  const wikiLinks = new Set<string>();
  const rendered = renderMarkdown(markdown, {
    siteOrigin: config.site.origin,
    entry: linkedEntries(routes, testVocabulary),
    pageExists: (slug) => Boolean(wikiLinks.add(slug)),
  });
  return linkWarnings(rendered, wikiLinks, routes, testVocabulary, sectionsOf);
}

it('pagesOfSectionLinks names the pages to read, once', () => {
  const { siteLinks } = renderMarkdown(
    '[[Elm Park#A]] [[Elm Park#B]] [[Zoo]] [[#C]] [[areas/old-town#D]] [x](/districts/old-town#E) [y](/recent#F) [z](/zoo#top)',
    { siteOrigin: config.site.origin, entry: linkedEntries(routesFor(config), testVocabulary) },
  );
  expect(pagesOfSectionLinks({ siteLinks }, routesFor(config), testVocabulary)).toEqual([
    'elm-park',
    'areas/old-town',
  ]);
});

describe('linkWarnings', () => {
  it.each([
    '[a page](/elm-park), [[Elm Park]], [with a slash](/elm-park/)',
    '[home](/), [changes](/recent), [lists](/types), [tags](/tags), [events](/events)',
    '[parks](/types/park), [a ward](/wards/old-town), [the wards](/wards), [[areas/old-town]]',
    '[search](/search?q=elm), [questions](/questions), [add a page](/edit), [slash](/search/)',
    `[a question](/questions/${'0a'.repeat(16)}), [edit](/edit/elm-park), [edit](/edit/types/park)`,
    '[history](/edit/elm-park/history), [a version](/edit/areas/old-town/revisions/r-1)',
    '[an old address of the wards](/districts/old-town)',
    '[a file of the instance](/files/minutes.pdf)',
    '[another site](https://example.org/admin#x), [mail](mailto:hi@example.org)',
    '[the top](#top), [words](/elm-park#:~:text=old%20oak), [nothing](#)',
    'A source.[^1]\n\n[^1]: The book.',
  ])('has nothing to say about %s', (markdown) => {
    expect(warnings(markdown)).toEqual([]);
  });

  it.each(['/admin', '/account/photos', '/assets/x.css', '/api/health', '/login', '/offline'])(
    'warns about %s, which the engine uses itself',
    (path) => {
      expect(warnings(`[x](${path})`)).toEqual([{ kind: 'own', link: path }]);
      expect(warnings(`[x](${config.site.origin}${path})`)).toEqual([{ kind: 'own', link: path }]);
    },
  );

  it('warns about a wiki link to such an address, and knows what readers find there', () => {
    expect(warnings('[[Admin]] and [[ Events |the events]] and [[wards]]')).toEqual([
      { kind: 'own', link: '[[Admin]]' },
      { kind: 'own', link: '[[Events]]', instead: '[Events](/events)' },
      { kind: 'own', link: '[[wards]]', instead: '[wards](/wards)' },
    ]);
  });

  it('warns about an address that no page can have', () => {
    expect(warnings('[x](/Elm-Park), [y](/places/elm-park)')).toEqual([
      { kind: 'no-page', link: '/Elm-Park' },
      { kind: 'no-page', link: '/places/elm-park' },
    ]);
  });

  it('warns about an entry that the vocabulary does not have', () => {
    expect(warnings('[[areas/nowhere]]')).toEqual([
      { kind: 'no-entry', link: '[[areas/nowhere]]' },
    ]);
    expect(warnings('[x](/wards/nowhere)')).toEqual([
      { kind: 'no-page', link: '/wards/nowhere', prefix: 'areas' },
    ]);
    // The name of the description page, which is no address.
    expect(warnings('[x](/areas/old-town)')).toEqual([{ kind: 'own', link: '/areas/old-town' }]);
  });

  it('warns about an address in the list of a kind of entry, whatever is wrong with it', () => {
    const site = { ...testConfig, areaPath: 'areas', formerAreaPaths: ['districts'] };
    const links = {
      '/areas/Old-Town': 'areas',
      '/districts/nowhere': 'areas',
      '/types/Park': 'types',
      '/types/nowhere/': 'types',
      '/types/park/more': 'types',
      '/tags/History': 'tags',
      '/events/Music': 'events',
    };
    for (const [link, prefix] of Object.entries(links))
      expect(warnings(`[x](${link})`, site)).toEqual([{ kind: 'no-page', link, prefix }]);
  });

  it.each([
    '/search/bogus',
    '/questions/not-an-id',
    '/edit/a/b/c',
    '/edit/Elm-Park',
    '/edit/admin',
  ])('warns about %s, which only looks like a page for readers', (link) => {
    expect(warnings(`[x](${link})`)).toEqual([{ kind: 'own', link }]);
  });

  it('warns about a section of the text that it does not have', () => {
    expect(warnings('## History\n\n[a](#history), [[#History]], [b](#food), [[#Food|c]]')).toEqual([
      { kind: 'section', link: '#food' },
    ]);
  });

  it('warns about a section of another page only if it knows the sections of that page', () => {
    const text =
      '[[Elm Park#History]], [x](/elm-park#food), [[areas/old-town#Food]], [home](/#food)';
    expect(warnings(text)).toEqual([{ kind: 'section', link: '/#food' }]);
    const sections = new Map([
      ['elm-park', new Set(['history'])],
      ['areas/old-town', new Set<string>()],
    ]);
    expect(warnings(text, config, sections)).toEqual([
      { kind: 'section', link: '/elm-park#food' },
      { kind: 'section', link: '/wards/old-town#food' },
      { kind: 'section', link: '/#food' },
    ]);
  });

  it('has nothing to say about a link to a footnote', () => {
    expect(warnings('A[^1] and [x](#user-content-fn-1)\n\n[^1]: The book.')).toEqual([]);
  });

  it('names the page of a wiki link that the engine uses itself', () => {
    expect(warnings('[[Events#Music]]')).toEqual([
      { kind: 'own', link: '[[Events]]', instead: '[Events](/events)' },
    ]);
  });

  it('stays fast with many dots in a folder of the address', () => {
    const path = `/${'.'.repeat(100_000)}/x`;
    expect(warnings(`[x](${path})`)).toEqual([{ kind: 'no-page', link: path }]);
    expect(warnings('[x](/a.b/c.pdf), [y](/a.b/c)')).toEqual([{ kind: 'no-page', link: '/a.b/c' }]);
  });

  it('says everything once', () => {
    expect(warnings('[x](/admin), [y](/admin), [[Admin]], [[Admin]]')).toHaveLength(2);
  });
});
