import { env } from 'cloudflare:workers';
import { applyD1Migrations, reset } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { RevisionConflictError } from '@local-gazetteer/core';
import {
  D1PageRepository,
  R2HtmlStore,
  approveRevision,
  rebuildAll,
  renderTarget,
  submitRevision,
  syncDescriptionTitles,
} from '../src/index.js';
import { admin, makeDeps, readVersion, revision, source, waitingKeys } from './helpers.js';

const diner = source(
  {
    title: "Lucky's Diner",
    type: 'place',
    place_type: 'restaurant',
    area: 'old-town',
    tags: '[breakfast]',
  },
  'Across from [[Elm Park]].',
);
const park = source(
  { title: 'Elm Park', type: 'place', place_type: 'park', area: 'riverside' },
  'Green.',
);

async function html(key: string) {
  return (await new R2HtmlStore(env.CONTENT).get(key))?.html;
}

describe('submitRevision', () => {
  it('links to a section, and counts the link as one to the page or the entry', async () => {
    const deps = makeDeps();
    await submitRevision(
      deps,
      revision(
        'elm-park',
        source({ title: 'Elm Park', type: 'topic' }, '## Early history\n\nOld.'),
      ),
    );
    await submitRevision(
      deps,
      revision(
        'areas/old-town',
        source({ title: 'Old Town', type: 'description' }, '## Food\n\nPie.\n\n## Main\n\nIt.'),
      ),
    );
    const text =
      '[[Elm Park#Early history]], [x](/elm-park#early-history), [[areas/old-town#Food]], [[Zoo#Cats]]';
    await submitRevision(
      deps,
      revision('bakery', source({ title: 'Bakery', type: 'topic' }, text)),
    );

    expect(await deps.repo.linksOf('bakery')).toEqual(['areas/old-town', 'elm-park', 'zoo']);
    const bakery = await html('html/bakery.html');
    expect(bakery).toContain('<a href="/elm-park#early-history" class="wikilink">');
    expect(bakery).toContain('<a href="/areas/old-town#food" class="wikilink">');
    expect(bakery).toContain('<a href="/zoo#cats" class="wikilink wikilink-missing">');
    const park = await html('html/elm-park.html');
    expect(park).toContain('<h2 id="early-history">Early history</h2>');
    expect(park).toContain('<li><a href="/bakery">Bakery</a></li>');
    const area = (await html('html/areas/old-town.html')) ?? '';
    expect(area).toContain('<li><a href="/bakery">Bakery</a></li>');
    const ids = [...area.matchAll(/ id="([^"]*)"/g)].map((match) => match[1]);
    expect(ids).toEqual([...new Set(ids)]);
    expect(ids).toEqual(expect.arrayContaining(['main', 'food', 'section-main']));
  });

  it('stores a published revision, renders the page and its listings, and purges their paths', async () => {
    const deps = makeDeps();
    const result = await submitRevision(deps, revision('luckys-diner', diner));

    expect(result).toEqual({
      ok: true,
      status: 'published',
      revisionId: 'rev-0001',
      rendered: [
        'html/luckys-diner.html',
        'html/index.html',
        'html/recent.html',
        'html/areas/old-town.html',
        'html/types/restaurant.html',
        'html/types/food-and-drink.html',
        'html/tags/breakfast.html',
        'html/map/places.geojson.html',
        'html/offline.html',
        'html/areas.html',
        'html/types.html',
        'html/events.html',
        'html/tags.html',
      ],
      waiting: [],
    });
    expect(deps.purger.calls).toEqual([
      [
        'path:/luckys-diner',
        'path:/',
        'path:/recent',
        'path:/areas/old-town',
        'path:/types/restaurant',
        'path:/types/food-and-drink',
        'path:/tags/breakfast',
        'path:/map/places.geojson',
        'path:/offline',
        'path:/areas',
        'path:/types',
        'path:/events',
        'path:/tags',
        // The target of a red link, which has no page.
        'path:/elm-park',
      ],
    ]);
    expect(await html('html/luckys-diner.html')).toContain('<h1>Lucky&#39;s Diner</h1>');
    expect(await html('html/types/restaurant.html')).toContain('<a href="/luckys-diner">');
    expect(await html('html/types/food-and-drink.html')).toContain('<a href="/luckys-diner">');

    const object = await env.CONTENT.head('html/luckys-diner.html');
    expect(object?.customMetadata).toMatchObject({ cacheTags: 'html,path:/luckys-diner' });
    expect(object?.customMetadata?.etag).toMatch(/^[0-9a-f]{8}$/);
  });

  it('turns a red link blue and adds a backlink when the linked page is created', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('luckys-diner', diner));
    expect(await html('html/luckys-diner.html')).toContain('class="wikilink wikilink-missing"');

    const result = await submitRevision(deps, revision('elm-park', park));
    expect(result.ok && result.status === 'published' && result.rendered).toContain(
      'html/luckys-diner.html',
    );
    expect(await html('html/luckys-diner.html')).toContain(
      '<a href="/elm-park" class="wikilink">Elm Park</a>',
    );
    expect(await html('html/elm-park.html')).toContain('Pages that link here');
  });

  it('re-renders the old listings when a page moves to another area', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('luckys-diner', diner));
    await submitRevision(
      deps,
      revision('luckys-diner', diner.replace('old-town', 'riverside').replace('[breakfast]', '[]')),
    );
    // Old Town has no pages and no description now, so it has no page either.
    expect(await html('html/areas/old-town.html')).toBeUndefined();
    expect(await html('html/areas/riverside.html')).toContain('/luckys-diner');
    expect(await html('html/tags/breakfast.html')).toBeUndefined();
  });

  it('shows the summary on a page only while the page has no text', async () => {
    const deps = makeDeps();
    const lead = '<p class="page-summary">Swings and shade.</p>';
    const withBody = (body: string) =>
      source({ title: 'Elm Park', type: 'topic', summary: 'Swings and shade.' }, body);
    // Only the rendered result decides.
    for (const body of ['', '<!-- Someone should write this. -->', '[^1]: The Courier, 1951.']) {
      await submitRevision(deps, revision('elm-park', withBody(body)));
      expect(await html('html/elm-park.html'), body).toContain(lead);
    }
    await submitRevision(deps, revision('elm-park', withBody('Green.')));
    const page = await html('html/elm-park.html');
    expect(page).not.toContain('page-summary');
    expect(page).toContain('<meta name="description" content="Swings and shade.">');
  });

  it('keeps every revision and links each to its parent', async () => {
    const deps = makeDeps();
    const at = (createdAt: string) => ({ createdAt });
    await submitRevision(deps, revision('luckys-diner', diner, at('2026-06-01T12:01:00.000Z')));
    await submitRevision(
      deps,
      revision('luckys-diner', diner.replace('Across', 'Opposite'), at('2026-06-01T12:02:00.000Z')),
    );
    const repo = new D1PageRepository(env.DB);
    const second = await repo.getRevision('rev-0002');
    expect(second?.parentRevisionId).toBe('rev-0001');
    expect((await repo.getPage('luckys-diner'))?.createdAt).toBe('2026-06-01T12:01:00.000Z');
    expect((await repo.getPage('luckys-diner'))?.updatedAt).toBe('2026-06-01T12:02:00.000Z');
  });

  it('holds edits by new accounts for review and renders nothing', async () => {
    const deps = makeDeps();
    const author = {
      id: 'system',
      trustLevel: 'new',
      publishedEditCount: 0,
      status: 'active',
    } as const;
    const result = await submitRevision(deps, revision('luckys-diner', diner, { author }));
    expect(result).toEqual({
      ok: true,
      status: 'pending',
      needsModerator: false,
      revisionId: 'rev-0001',
    });
    expect(await html('html/luckys-diner.html')).toBeUndefined();
    expect(await new D1PageRepository(env.DB).getPage('luckys-diner')).toBeNull();
    expect(deps.purger.calls).toEqual([]);
  });

  it.each([
    ['a reserved slug', 'api', diner, 'can’t be used'],
    ['an invalid slug', 'Bad Slug', diner, 'can’t be used'],
    ['invalid frontmatter', 'x', source({ type: 'place' }), 'title is required'],
  ])('refuses %s', async (_name, slug, src, message) => {
    const result = await submitRevision(makeDeps(), revision(slug, src));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join()).toContain(message);
  });

  it('refuses edits by suspended accounts', async () => {
    const author = {
      id: 'system',
      trustLevel: 'admin',
      publishedEditCount: 0,
      status: 'suspended',
    } as const;
    expect(await submitRevision(makeDeps(), revision('x', diner, { author }))).toEqual({
      ok: false,
      errors: ['This account can’t edit'],
    });
  });

  it('still succeeds when the cache purge fails', async () => {
    const errors: unknown[] = [];
    const deps = makeDeps({
      purger: {
        purgeTags: async () => {
          throw new Error('purge down');
        },
      },
      onPurgeError: (e) => errors.push(e),
    });
    const result = await submitRevision(deps, revision('luckys-diner', diner));
    expect(result.ok).toBe(true);
    expect(errors).toHaveLength(1);
  });

  it('uses the given timestamp for imports', async () => {
    const deps = makeDeps();
    await submitRevision(
      deps,
      revision('luckys-diner', diner, { createdAt: '2020-01-01T00:00:00.000Z' }),
    );
    expect((await new D1PageRepository(env.DB).getPage('luckys-diner'))?.updatedAt).toBe(
      '2020-01-01T00:00:00.000Z',
    );
  });
});

describe('submitRevision without rendering', () => {
  it('stores and publishes the revision but renders and purges nothing', async () => {
    const deps = makeDeps();
    const result = await submitRevision(deps, revision('luckys-diner', diner), { render: false });
    expect(result).toEqual({
      ok: true,
      status: 'published',
      revisionId: 'rev-0001',
      rendered: [],
      waiting: [],
    });
    expect(await waitingKeys()).toEqual([]);
    expect(await new D1PageRepository(env.DB).getPage('luckys-diner')).not.toBeNull();
    expect(await new D1PageRepository(env.DB).linksOf('luckys-diner')).toEqual(['elm-park']);
    expect(await html('html/luckys-diner.html')).toBeUndefined();
    expect(deps.purger.calls).toEqual([]);
  });

  it('produces the same site after rebuildAll as rendering on every edit', async () => {
    const live = makeDeps();
    await submitRevision(live, revision('luckys-diner', diner));
    await submitRevision(live, revision('elm-park', park));
    const liveHtml = await html('html/luckys-diner.html');

    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    const bulk = makeDeps();
    await submitRevision(bulk, revision('luckys-diner', diner), { render: false });
    await submitRevision(bulk, revision('elm-park', park), { render: false });
    await rebuildAll(bulk);
    expect(await html('html/luckys-diner.html')).toBe(liveHtml);
  });
});

describe('rebuildAll', () => {
  it('reads the page list once, however many listings it renders', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('luckys-diner', diner), { render: false });
    await submitRevision(deps, revision('elm-park', park), { render: false });
    const listPages = vi.spyOn(deps.repo, 'listPages');
    const recentChanges = vi.spyOn(deps.repo, 'recentChanges');
    await rebuildAll(deps);
    // Shared by rebuildAll itself and every listing target.
    expect(listPages).toHaveBeenCalledTimes(1);
    expect(recentChanges).toHaveBeenCalledTimes(2); // home (10) and recent changes (100)
  });

  it('renders every target from the database and purges all HTML', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('luckys-diner', diner));
    await submitRevision(deps, revision('elm-park', park));
    await env.CONTENT.delete('html/elm-park.html');
    deps.purger.calls.length = 0;

    const keys = await rebuildAll(deps);
    expect(keys).toEqual(
      expect.arrayContaining([
        'html/index.html',
        'html/elm-park.html',
        'html/areas/riverside.html',
        'html/tags/breakfast.html',
      ]),
    );
    expect(await html('html/elm-park.html')).toContain('<h1>Elm Park</h1>');
    expect(deps.purger.calls).toHaveLength(1);
    expect(deps.purger.calls[0]).toEqual(
      expect.arrayContaining(['html', 'path:/', 'path:/elm-park', 'path:/tags/breakfast']),
    );
  });
});

describe('renderTarget', () => {
  it('returns null for targets that do not exist', async () => {
    const deps = makeDeps();
    expect(await renderTarget(deps, { kind: 'page', slug: 'nowhere' })).toBeNull();
    expect(await renderTarget(deps, { kind: 'area', slug: 'nowhere' })).toBeNull();
    expect(await renderTarget(deps, { kind: 'place-type', slug: 'nowhere' })).toBeNull();
  });

  it('still renders a page whose source no longer validates', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('luckys-diner', diner));
    const out = await renderTarget(
      {
        ...deps,
        vocabulary: { areas: [], groups: [], placeTypes: [], eventCategories: [], tags: [] },
      },
      { kind: 'page', slug: 'luckys-diner' },
    );
    expect(out).toContain('Across from');
    // The frontmatter block must not leak into the page as a rule and a heading.
    expect(out).not.toContain('place_type:');
    expect(out).not.toContain('<hr>');
  });
});

describe('submitRevision: conflicts', () => {
  it('refuses an edit that started from an older revision, and stores nothing', async () => {
    const deps = makeDeps();
    const first = await submitRevision(deps, revision('elm-park', park));
    const second = await submitRevision(deps, revision('elm-park', park.replace('Green.', 'Two.')));
    if (!first.ok || !second.ok) throw new Error('setup failed');

    const stale = await submitRevision(
      deps,
      revision('elm-park', park.replace('Green.', 'Stale.'), { baseRevisionId: first.revisionId }),
    );
    expect(stale).toMatchObject({ ok: false, conflict: true });
    expect((await deps.repo.getPage('elm-park'))?.currentRevisionId).toBe(second.revisionId);
    expect(await html('html/elm-park.html')).toContain('Two.');
  });

  it('refuses to create a page that already exists when the editor started from nothing', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('elm-park', park));
    const result = await submitRevision(deps, revision('elm-park', park, { baseRevisionId: null }));
    expect(result).toMatchObject({ ok: false, conflict: true });
  });

  it('accepts an edit based on the current revision', async () => {
    const deps = makeDeps();
    const first = await submitRevision(deps, revision('elm-park', park));
    if (!first.ok) throw new Error('setup failed');
    const result = await submitRevision(
      deps,
      revision('elm-park', park.replace('Green.', 'New.'), { baseRevisionId: first.revisionId }),
    );
    expect(result).toMatchObject({ ok: true, status: 'published' });
  });

  it('lets only one of two edits from the same revision publish when they race', async () => {
    const deps = makeDeps();
    const first = await submitRevision(deps, revision('elm-park', park));
    if (!first.ok) throw new Error('setup failed');
    const page = await deps.repo.getPage('elm-park');
    if (!page) throw new Error('setup failed');
    // Both edits read revision 1 before either one wrote. Call the repository directly
    // with the same parent, the state that two concurrent requests reach.
    const edit = (id: string) =>
      deps.repo.publishRevision(
        {
          id,
          slug: 'elm-park',
          parentRevisionId: first.revisionId,
          authorId: 'system',
          source: park,
          summary: '',
          status: 'published',
          createdAt: '2026-06-02T00:00:00.000Z',
        },
        { ...page, currentRevisionId: id },
        { links: [], photos: [] },
      );
    await edit('race-a');
    await expect(edit('race-b')).rejects.toBeInstanceOf(RevisionConflictError);
    expect((await deps.repo.getPage('elm-park'))?.currentRevisionId).toBe('race-a');
    // The losing batch rolled back: its revision was never stored.
    expect(await deps.repo.getRevision('race-b')).toBeNull();
  });

  it('refuses a second creation of the same page when they race', async () => {
    const deps = makeDeps();
    const create = (id: string) =>
      deps.repo.publishRevision(
        {
          id,
          slug: 'elm-park',
          parentRevisionId: null,
          authorId: 'system',
          source: park,
          summary: '',
          status: 'published',
          createdAt: '2026-06-02T00:00:00.000Z',
        },
        {
          slug: 'elm-park',
          title: 'Elm Park',
          type: 'place',
          tags: [],
          currentRevisionId: id,
          createdAt: '2026-06-02T00:00:00.000Z',
          updatedAt: '2026-06-02T00:00:00.000Z',
        },
        { links: [], photos: [] },
      );
    await create('new-a');
    await expect(create('new-b')).rejects.toBeInstanceOf(RevisionConflictError);
    expect(await deps.repo.getRevision('new-b')).toBeNull();
  });
});

describe('submitRevision: partial failures', () => {
  it('succeeds, purges the pages it stored, and names the page that has to wait', async () => {
    const deps = makeDeps();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const put = deps.html.put.bind(deps.html);
    vi.spyOn(deps.html, 'put').mockImplementation(async (key, value) => {
      if (key === 'html/recent.html') throw new Error('storage down');
      return put(key, value);
    });
    const result = await submitRevision(deps, revision('luckys-diner', diner));
    expect(result).toMatchObject({ ok: true, status: 'published', waiting: ['html/recent.html'] });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    expect(deps.purger.calls).toHaveLength(1);
    expect(deps.purger.calls[0]).toContain('path:/tags');
    expect(deps.purger.calls[0]).not.toContain('path:/recent');
    expect(await deps.repo.getPage('luckys-diner')).not.toBeNull();
    expect(await html('html/luckys-diner.html')).toContain('Diner');
    expect(await waitingKeys()).toEqual(['html/recent.html']);
  });
});

describe('rebuildAll: stale files', () => {
  it('deletes stored pages that no longer have a source and purges their paths', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('elm-park', park));
    await env.CONTENT.put('html/tags/forgotten.html', 'old');
    await env.CONTENT.put('html/areas/removed.html', 'old');
    deps.purger.calls.length = 0;

    await rebuildAll(deps);
    expect(await html('html/tags/forgotten.html')).toBeUndefined();
    expect(await html('html/areas/removed.html')).toBeUndefined();
    expect(await env.CONTENT.head('html/elm-park.html')).not.toBeNull();
    expect(deps.purger.calls[0]).toEqual(
      expect.arrayContaining(['path:/tags/forgotten', 'path:/areas/removed']),
    );
  });
});

describe('recent changes', () => {
  it('lists published revisions newest first by the time they went live', async () => {
    const deps = makeDeps();
    await submitRevision(
      deps,
      revision('elm-park', park, { createdAt: '2026-01-02T00:00:00.000Z' }),
    );
    await submitRevision(
      deps,
      revision('luckys-diner', diner, { createdAt: '2026-01-03T00:00:00.000Z' }),
    );
    const recent = await deps.repo.recentChanges(10);
    expect(recent.map((r) => [r.slug, r.createdAt])).toEqual([
      ['luckys-diner', '2026-01-03T00:00:00.000Z'],
      ['elm-park', '2026-01-02T00:00:00.000Z'],
    ]);
  });
});

describe('description pages', () => {
  const oldTown = source(
    { title: 'Old Town', type: 'description', summary: 'The first streets, around the square.' },
    'Laid out in 1871 around [[Courthouse Square]].',
  );
  const parkText = source({ title: 'Park', type: 'description' }, 'Most parks close at dusk.');

  it("renders an area's description on the area, above the area's listing", async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('luckys-diner', diner));
    deps.purger.calls.length = 0;
    const result = await submitRevision(deps, revision('areas/old-town', oldTown));

    expect(result.ok && result.status === 'published' && result.rendered).toEqual([
      'html/areas/old-town.html',
      'html/index.html',
      'html/recent.html',
      'html/map/places.geojson.html',
      'html/offline.html',
      'html/areas.html',
      'html/types.html',
      'html/events.html',
    ]);
    const out = (await html('html/areas/old-town.html')) ?? '';
    expect(out).toContain('Laid out in 1871');
    expect(out).toContain('<a href="/luckys-diner">');
    expect(out).toMatch(/href="\/edit\/areas\/old-town">.*Edit this page<\/a>/);
    expect(out.indexOf('Laid out in 1871')).toBeLessThan(out.indexOf('Pages in Old Town'));
    expect(await html('html/areas.html')).toContain('The first streets, around the square.');
    expect(await html('html/recent.html')).toContain('<a href="/areas/old-town">Old Town</a>');
  });

  it('gives an area with a description a page, even with no pages in it', async () => {
    const deps = makeDeps();
    expect(await renderTarget(deps, { kind: 'area', slug: 'riverside' })).toBeNull();
    await submitRevision(
      deps,
      revision('areas/riverside', source({ title: 'Riverside', type: 'description' }, 'Water.')),
    );
    expect(await html('html/areas/riverside.html')).toContain('Water.');
    expect(await html('html/areas.html')).toContain('<a href="/areas/riverside">Riverside</a>');
  });

  it('shows the description of a place type and of a group above its listing', async () => {
    const deps = makeDeps();
    const result = await submitRevision(deps, revision('types/park', parkText));
    expect(result.ok && result.status === 'published' && result.rendered).toContain(
      'html/types/park.html',
    );
    expect(await html('html/types/park.html')).toContain('Most parks close at dusk.');
    expect(await html('html/types.html')).toContain('<a href="/types/park">Parks</a>');

    await submitRevision(deps, revision('luckys-diner', diner));
    await submitRevision(
      deps,
      revision(
        'types/food-and-drink',
        source({ title: 'Food and drink', type: 'description' }, 'Eat well.'),
      ),
    );
    const group = (await html('html/types/food-and-drink.html')) ?? '';
    expect(group).toContain('Eat well.');
    expect(group).toContain('<a href="/luckys-diner">');
  });

  it('gives a group a listing when one of its place types has a description page', async () => {
    const deps = makeDeps();
    const result = await submitRevision(deps, revision('types/park', parkText));
    expect(result.ok && result.status === 'published' && result.rendered).toContain(
      'html/types/parks-and-outdoors.html',
    );
    const group = (await html('html/types/parks-and-outdoors.html')) ?? '';
    expect(group).toContain('<a href="/types/park">Parks</a>');
    expect(group).toContain('Write a description');
    expect(await html('html/index.html')).toContain('/types/parks-and-outdoors');
  });

  it('links to an entry with its name, and re-renders the entry when a page starts linking to it', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('areas/old-town', oldTown));
    const result = await submitRevision(
      deps,
      revision(
        'elm-park',
        source(
          { title: 'Elm Park', type: 'place' },
          'Near [[areas/old-town]], not [[areas/nowhere]].',
        ),
      ),
    );
    expect(result.ok && result.status === 'published' && result.rendered).toContain(
      'html/areas/old-town.html',
    );
    const park = (await html('html/elm-park.html')) ?? '';
    expect(park).toContain('<a href="/areas/old-town" class="wikilink">Old Town</a>');
    expect(park).toContain('not areas/nowhere.');
    expect(await html('html/areas/old-town.html')).toContain('Pages that link here');
  });

  it.each([
    ['a description slug with another type', 'areas/old-town', diner, 'must be description'],
    ['type description on another slug', 'elm-park', oldTown, 'only for the page of an area'],
    ['an entry that does not exist', 'areas/nowhere', oldTown, 'names no area'],
    ['a tag that nobody approved', 'tags/farm', oldTown, 'approved tag of this site'],
    ['the area path as a slug', 'areas', diner, 'can’t be used as a page name'],
  ])('refuses %s', async (_name, slug, src, message) => {
    const result = await submitRevision(makeDeps(), revision(slug, src));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors[0]).toContain(message);
  });

  it("refuses a description page whose title is not the entry's name", async () => {
    const result = await submitRevision(
      makeDeps(),
      revision('areas/old-town', source({ title: 'Downtown', type: 'description' })),
    );
    expect(result).toEqual({
      ok: false,
      errors: ['the title of this page is the name of what it describes: "Old Town"'],
    });
  });

  it('leaves top-level slugs to ordinary pages, even the slug of an area', async () => {
    const result = await submitRevision(
      makeDeps(),
      revision('old-town', source({ title: 'Old Town Bakery', type: 'place' })),
    );
    expect(result.ok).toBe(true);
    expect(await html('html/old-town.html')).toContain('Old Town Bakery');
  });

  it('moves areas to a new area path on rebuild, and removes the old files', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('luckys-diner', diner));
    await submitRevision(deps, revision('areas/old-town', oldTown));
    const wards = { ...deps.config, areaPath: 'wards', formerAreaPaths: ['areas'] };
    await rebuildAll({ ...deps, config: wards });

    expect(await html('html/wards/old-town.html')).toContain('Laid out in 1871');
    expect(await html('html/wards.html')).toContain('<a href="/wards/old-town">');
    expect(await html('html/luckys-diner.html')).toContain('<a href="/wards/old-town">');
    expect(await html('html/areas/old-town.html')).toBeUndefined();
    expect(await html('html/areas.html')).toBeUndefined();
  });

  it('refuses to rebuild when a page has the slug of the new area path', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('wards', source({ title: 'Wards', type: 'topic' })));
    await expect(
      rebuildAll({ ...deps, config: { ...deps.config, areaPath: 'wards' } }),
    ).rejects.toThrow(/the engine or the area path reserves: wards/);
  });

  it('refuses to rebuild when a newer engine reserves the slug of a page', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('fairs', source({ title: 'Events', type: 'topic' })));
    await env.DB.prepare("UPDATE pages SET slug = 'events' WHERE slug = 'fairs'").run();
    await expect(rebuildAll(deps)).rejects.toThrow(/the area path reserves: events/);
  });

  it('renders an area index that says so when the site has no areas', async () => {
    const deps = makeDeps();
    const none = { ...deps, vocabulary: { ...deps.vocabulary, areas: [] } };
    await submitRevision(none, revision('elm-park', park.replace('area: riverside\n', '')));
    const keys = await rebuildAll(none);
    expect(keys).toContain('html/areas.html');
    expect(await html('html/areas.html')).toContain('No neighborhoods yet.');
    expect(await html('html/index.html')).not.toContain('href="/areas"');
  });
});

describe('syncDescriptionTitles', () => {
  const text = (title: string, body = '') => source({ title, type: 'description' }, body);
  const renamed = (deps: ReturnType<typeof makeDeps>, name = 'Historic Old Town') => ({
    ...deps,
    vocabulary: {
      ...deps.vocabulary,
      areas: deps.vocabulary.areas.map((a) => (a.slug === 'old-town' ? { ...a, name } : a)),
    },
  });

  it('gives a description page the new name of its entry on rebuild', async () => {
    const deps = makeDeps();
    await submitRevision(
      deps,
      revision(
        'areas/old-town',
        `---\n# Our oldest streets\ntitle: Old Town\ntype: description\ntags: [history]\n---\n\nText.`,
      ),
    );
    const before = await deps.repo.getPage('areas/old-town');
    await rebuildAll(renamed(deps));

    const page = await deps.repo.getPage('areas/old-town');
    expect(page?.title).toBe('Historic Old Town');
    const latest = await readVersion(page?.currentRevisionId);
    expect(latest).toMatchObject({
      authorId: 'system',
      parentRevisionId: before?.currentRevisionId,
      summary: 'Renamed to "Historic Old Town"',
    });
    expect(latest.source).toBe(
      '---\n# Our oldest streets\ntitle: Historic Old Town\ntype: description\ntags: [ history ]\n---\n\nText.',
    );
    expect(await html('html/recent.html')).toContain('Historic Old Town');
  });

  it('changes nothing when every title matches, and creates no pages', async () => {
    const deps = makeDeps();
    expect(await syncDescriptionTitles(deps)).toEqual({ renamed: [], skipped: [] });
    await submitRevision(deps, revision('areas/old-town', text('Old Town')));
    expect(await syncDescriptionTitles(deps)).toEqual({ renamed: [], skipped: [] });
    expect(await deps.repo.getPage('areas/riverside')).toBeNull();
  });

  it('keeps an edit that someone published after the check, instead of replacing it', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('areas/old-town', text('Old Town', 'First.')));
    const stale = await deps.repo.getPage('areas/old-town');
    await submitRevision(
      deps,
      revision('areas/old-town', text('Old Town', 'Got there first.'), {
        baseRevisionId: stale?.currentRevisionId ?? null,
      }),
    );
    const repo = deps.repo;
    // The check reads the page as it was before the resident's edit.
    const late = Object.assign(Object.create(repo) as typeof repo, {
      getPage: (slug: string) =>
        slug === 'areas/old-town' ? Promise.resolve(stale) : repo.getPage(slug),
    });
    expect(await syncDescriptionTitles({ ...renamed(deps), repo: late })).toEqual({
      renamed: [],
      skipped: [{ slug: 'areas/old-town', reason: 'someone else changed it first' }],
    });
    const page = await repo.getPage('areas/old-town');
    const current = await readVersion(page?.currentRevisionId);
    expect(current.source).toContain('Got there first.');
  });

  it('skips a page it cannot rename, and rebuildAll still renders', async () => {
    const deps = makeDeps();
    await submitRevision(
      deps,
      revision(
        'areas/old-town',
        source({
          title: 'Old Town',
          type: 'description',
          location: '{ lat: 40.01, lng: -100.01 }',
        }),
      ),
    );
    // A smaller map leaves the page's location outside, so its next revision is refused.
    const smaller = {
      ...deps.config,
      map: {
        ...deps.config.map,
        bounds: { sw: { lat: 39.95, lng: -100.05 }, ne: { lat: 40.005, lng: -99.95 } },
      },
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await rebuildAll({ ...renamed(deps, 'New Name'), config: smaller });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('the page "areas/old-town" keeps its old title'),
    );
    warn.mockRestore();
    expect((await deps.repo.getPage('areas/old-town'))?.title).toBe('Old Town');
    expect(await html('html/areas/old-town.html')).toContain('<h1>New Name</h1>');
  });

  it('skips a page whose stored source has no frontmatter it can read', async () => {
    const deps = makeDeps();
    const page = {
      slug: 'areas/old-town',
      title: 'Old Town',
      type: 'description' as const,
      tags: [],
      currentRevisionId: 'rev-raw',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await deps.repo.publishRevision(
      {
        ...revision('areas/old-town', 'no frontmatter'),
        id: 'rev-raw',
        parentRevisionId: null,
        authorId: 'system',
        status: 'published',
        createdAt: page.createdAt,
        summary: '',
      },
      page,
      { links: [], photos: [] },
    );
    expect(await syncDescriptionTitles(renamed(deps, 'New Name'))).toEqual({
      renamed: [],
      skipped: [{ slug: 'areas/old-town', reason: 'its source has no readable frontmatter' }],
    });
  });
});

describe('approveRevision', () => {
  const newcomer = {
    id: 'system',
    trustLevel: 'new',
    publishedEditCount: 0,
    status: 'active',
  } as const;

  async function pending(src = diner, deps = makeDeps()) {
    const result = await submitRevision(deps, revision('luckys-diner', src, { author: newcomer }));
    if (!result.ok) throw new Error(result.errors.join());
    return { deps, id: result.revisionId };
  }

  it('publishes a pending new page, renders it and dates it at approval', async () => {
    const { deps, id } = await pending();
    const result = await approveRevision(deps, id, admin);
    expect(result).toMatchObject({ ok: true, status: 'published', revisionId: id });
    if (result.ok && result.status === 'published')
      expect(result.rendered).toContain('html/luckys-diner.html');
    const page = await new D1PageRepository(env.DB).getPage('luckys-diner');
    expect(page?.updatedAt).toBe('2026-06-01T12:02:00.000Z');
    const row = await env.DB.prepare(
      'SELECT status, created_at, published_at FROM revisions',
    ).first();
    expect(row).toEqual({
      status: 'published',
      created_at: '2026-06-01T12:01:00.000Z',
      published_at: '2026-06-01T12:02:00.000Z',
    });
  });

  it('refuses an edit that is not pending', async () => {
    const { deps, id } = await pending();
    await approveRevision(deps, id, admin);
    expect(await approveRevision(deps, id, admin)).toEqual({
      ok: false,
      errors: ['This edit isn’t waiting for review'],
    });
    expect(await approveRevision(deps, 'nope', admin)).toMatchObject({ ok: false });
  });

  it('refuses an edit that no longer validates under the vocabulary', async () => {
    const { deps, id } = await pending();
    const vocabulary = { areas: [], groups: [], placeTypes: [], eventCategories: [], tags: [] };
    const result = await approveRevision({ ...deps, vocabulary }, id, admin);
    expect(result).toMatchObject({ ok: false });
  });

  it('refuses an edit to the description of an entry that left the vocabulary', async () => {
    const deps = makeDeps();
    const result = await submitRevision(
      deps,
      revision('types/park', source({ title: 'Park', type: 'description' }), { author: newcomer }),
    );
    if (!result.ok) throw new Error(result.errors.join());
    const vocabulary = {
      ...deps.vocabulary,
      placeTypes: deps.vocabulary.placeTypes.filter((t) => t.slug !== 'park'),
    };
    expect(await approveRevision({ ...deps, vocabulary }, result.revisionId, admin)).toMatchObject({
      ok: false,
      errors: [expect.stringContaining('names no area, group, place type')],
    });
  });

  it('refuses when another edit went live between the check and the write', async () => {
    const { deps, id } = await pending();
    const racing = {
      ...deps,
      repo: Object.assign(Object.create(deps.repo) as D1PageRepository, {
        publishPendingRevision: async () => {
          throw new RevisionConflictError('luckys-diner');
        },
      }),
    };
    expect(await approveRevision(racing, id, admin)).toMatchObject({ ok: false, conflict: true });
  });

  it('rethrows unexpected storage errors', async () => {
    const { deps, id } = await pending();
    const broken = {
      ...deps,
      repo: Object.assign(Object.create(deps.repo) as D1PageRepository, {
        publishPendingRevision: async () => {
          throw new Error('disk full');
        },
      }),
    };
    await expect(approveRevision(broken, id, admin)).rejects.toThrow('disk full');
  });
});

describe('edit summaries', () => {
  it('refuses a summary over the length limit', async () => {
    const result = await submitRevision(
      makeDeps(),
      revision('luckys-diner', diner, { summary: 'x'.repeat(201) }),
    );
    expect(result).toEqual({
      ok: false,
      errors: ['The description of your change must be 200 characters or fewer'],
    });
  });
});

describe('a place with more than one place type', () => {
  const both = (types: string) =>
    source({ title: 'Inn', type: 'place', place_type: 'restaurant', other_place_types: types });
  const stored = (path: string) => html(`html${path}.html`);

  it('is in the listing of each type and group, until an edit drops the type', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('inn', both('[park]')));
    expect(await deps.repo.getPage('inn')).toMatchObject({
      placeType: 'restaurant',
      otherPlaceTypes: ['park'],
    });
    for (const path of ['restaurant', 'park', 'food-and-drink', 'parks-and-outdoors'])
      expect(await stored(`/types/${path}`), path).toContain('<a href="/inn">Inn</a>');
    expect((await deps.repo.listPages({ placeType: 'park' })).map((p) => p.slug)).toEqual(['inn']);

    await submitRevision(deps, revision('inn', both('[]')));
    expect(await deps.repo.getPage('inn')).not.toHaveProperty('otherPlaceTypes');
    expect(await stored('/types/park')).toBeUndefined();
    expect(await stored('/types/restaurant')).toContain('Inn');
  });

  it('keeps the place type of every page when migration 0007 runs', async () => {
    const at = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith('0007'));
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, at));
    const now = '2026-01-01T00:00:00.000Z';
    const old = (slug: string, type: string | null) => [
      env.DB.prepare(
        `INSERT INTO revisions (id, page_slug, author_id, source, status, created_at)
         VALUES (?, ?, 'system', '', 'published', ?)`,
      ).bind(slug, slug, now),
      env.DB.prepare(
        `INSERT INTO pages (slug, title, type, place_type, current_revision_id, created_at, updated_at)
         VALUES (?, ?, 'place', ?, ?, ?, ?)`,
      ).bind(slug, slug, type, slug, now, now),
    ];
    await env.DB.batch([...old('diner', 'restaurant'), ...old('spot', null)]);
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    const pages = await new D1PageRepository(env.DB).listPages();
    expect(pages.map((p) => [p.slug, p.placeType])).toEqual([
      ['diner', 'restaurant'],
      ['spot', undefined],
    ]);
  });
});
