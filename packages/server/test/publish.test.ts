import { env } from 'cloudflare:workers';
import { applyD1Migrations, reset } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { RevisionConflictError } from '@local-gazetteer/core';
import {
  D1PageRepository,
  approveRevision,
  rebuildAll,
  renderTarget,
  submitRevision,
  syncAreaPages,
} from '../src/index.js';
import { makeDeps, revision, source } from './helpers.js';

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
  return (await env.CONTENT.get(key))?.text();
}

describe('submitRevision', () => {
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
        'html/areas.html',
        'html/types.html',
      ],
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
        'path:/areas',
        'path:/types',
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
    expect(await html('html/areas/old-town.html')).not.toContain('/luckys-diner');
    expect(await html('html/areas/riverside.html')).toContain('/luckys-diner');
    expect(await html('html/tags/breakfast.html')).toContain('No pages yet.');
  });

  it('keeps every revision and links each to its parent', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('luckys-diner', diner));
    await submitRevision(deps, revision('luckys-diner', diner.replace('Across', 'Opposite')));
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
    expect(result).toEqual({ ok: true, status: 'pending', revisionId: 'rev-0001' });
    expect(await env.CONTENT.get('html/luckys-diner.html')).toBeNull();
    expect(await new D1PageRepository(env.DB).getPage('luckys-diner')).toBeNull();
    expect(deps.purger.calls).toEqual([]);
  });

  it.each([
    ['a reserved slug', 'api', diner, 'cannot be used'],
    ['an invalid slug', 'Bad Slug', diner, 'cannot be used'],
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
      errors: ['This account cannot edit'],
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
    expect(result).toEqual({ ok: true, status: 'published', revisionId: 'rev-0001', rendered: [] });
    expect(await new D1PageRepository(env.DB).getPage('luckys-diner')).not.toBeNull();
    expect(await new D1PageRepository(env.DB).linksOf('luckys-diner')).toEqual(['elm-park']);
    expect(await env.CONTENT.get('html/luckys-diner.html')).toBeNull();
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
    // One call from rebuildAll itself, one shared by every listing target.
    expect(listPages).toHaveBeenCalledTimes(2);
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
      { ...deps, vocabulary: { groups: [], placeTypes: [] } },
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
        [],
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
        [],
      );
    await create('new-a');
    await expect(create('new-b')).rejects.toBeInstanceOf(RevisionConflictError);
    expect(await deps.repo.getRevision('new-b')).toBeNull();
  });
});

describe('submitRevision: partial failures', () => {
  it('purges the pages it stored before a write failed, then reports the error', async () => {
    const deps = makeDeps();
    let puts = 0;
    const real = deps.html;
    deps.html = {
      ...real,
      get: (key) => real.get(key),
      list: (prefix) => real.list(prefix),
      delete: (key) => real.delete(key),
      put: async (key, value) => {
        if (++puts === 3) throw new Error('storage down');
        await real.put(key, value);
      },
    };
    await expect(submitRevision(deps, revision('luckys-diner', diner))).rejects.toThrow(
      'storage down',
    );
    expect(deps.purger.calls).toHaveLength(1);
    expect(deps.purger.calls[0]?.length).toBeGreaterThanOrEqual(2);
    // The database is the source of truth: the revision is published, and rebuildAll repairs.
    expect(await deps.repo.getPage('luckys-diner')).not.toBeNull();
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
    expect(await env.CONTENT.get('html/tags/forgotten.html')).toBeNull();
    expect(await env.CONTENT.get('html/areas/removed.html')).toBeNull();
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

describe('area pages', () => {
  const oldTown = source(
    { title: 'Old Town', type: 'area', summary: 'The first streets, around the square.' },
    'Laid out in 1871 around [[Courthouse Square]].',
  );

  it("renders an area's wiki page on the area, above the area's listing", async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('luckys-diner', diner));
    deps.purger.calls.length = 0;
    const result = await submitRevision(deps, revision('old-town', oldTown));

    expect(result.ok && result.status === 'published' && result.rendered).toEqual([
      'html/areas/old-town.html',
      'html/index.html',
      'html/recent.html',
      'html/areas.html',
      'html/types.html',
    ]);
    expect(await env.CONTENT.get('html/old-town.html')).toBeNull();
    const out = (await html('html/areas/old-town.html')) ?? '';
    expect(out).toContain('Laid out in 1871');
    expect(out).toContain('<a href="/luckys-diner">');
    expect(out.indexOf('Laid out in 1871')).toBeLessThan(out.indexOf('Pages in Old Town'));
    expect(await html('html/areas.html')).toContain('The first streets, around the square.');
    expect(await html('html/recent.html')).toContain('<a href="/areas/old-town">Old Town</a>');
  });

  it('shows a link to an area as an existing page, even before its text is written', async () => {
    const deps = makeDeps();
    await submitRevision(
      deps,
      revision('elm-park', source({ title: 'Elm Park', type: 'place' }, 'Near [[Old Town]].')),
    );
    expect(await html('html/elm-park.html')).toContain(
      '<a href="/old-town" class="wikilink">Old Town</a>',
    );
  });

  it('re-renders the area when a page starts linking to it', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('old-town', oldTown));
    const result = await submitRevision(
      deps,
      revision('elm-park', source({ title: 'Elm Park', type: 'place' }, 'Near [[Old Town]].')),
    );
    expect(result.ok && result.status === 'published' && result.rendered).toContain(
      'html/areas/old-town.html',
    );
    expect(await html('html/areas/old-town.html')).toContain('Pages that link here');
  });

  it.each([
    ['an area slug with another type', 'old-town', diner, 'its type must be area'],
    ['type area on another slug', 'elm-park', oldTown, 'only for the page of an area'],
    ['the area path as a slug', 'areas', diner, 'cannot be used as a page name'],
  ])('refuses %s', async (_name, slug, src, message) => {
    const result = await submitRevision(makeDeps(), revision(slug, src));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors[0]).toContain(message);
  });

  it('moves area pages to a new area path on rebuild, and removes the old files', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('luckys-diner', diner));
    await submitRevision(deps, revision('old-town', oldTown));
    const wards = { ...deps.config, areaPath: 'wards', formerAreaPaths: ['areas'] };
    await rebuildAll({ ...deps, config: wards });

    expect(await html('html/wards/old-town.html')).toContain('Laid out in 1871');
    expect(await html('html/wards.html')).toContain('<a href="/wards/old-town">');
    expect(await html('html/luckys-diner.html')).toContain('<a href="/wards/old-town">');
    expect(await env.CONTENT.get('html/areas/old-town.html')).toBeNull();
    expect(await env.CONTENT.get('html/areas.html')).toBeNull();
  });

  it('refuses to rebuild when a page has the slug of the new area path', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('wards', source({ title: 'Wards', type: 'topic' })));
    await expect(
      rebuildAll({ ...deps, config: { ...deps.config, areaPath: 'wards' } }),
    ).rejects.toThrow(/pages use a slug that the area path reserves: wards/);
  });

  it('renders no area index when the configuration has no areas', async () => {
    const deps = makeDeps({ config: { ...makeDeps().config, areas: [] } });
    await submitRevision(deps, revision('elm-park', park.replace('area: riverside\n', '')));
    const keys = await rebuildAll(deps);
    expect(keys).not.toContain('html/areas.html');
    expect(await html('html/index.html')).not.toContain('/areas');
  });
});

describe('syncAreaPages', () => {
  const areaPage = (title: string, body = '') => source({ title, type: 'area' }, body);

  it('creates an empty page for each area that has none, before rebuildAll renders', async () => {
    const deps = makeDeps();
    await submitRevision(
      deps,
      revision('old-town', areaPage('Old Town', 'Written by a resident.')),
    );
    await rebuildAll(deps);

    const created = await deps.repo.getPage('riverside');
    expect(created).toMatchObject({ title: 'Riverside', type: 'area', tags: [] });
    const first = await deps.repo.getRevision(created?.currentRevisionId ?? '');
    expect(first).toMatchObject({
      authorId: 'system',
      parentRevisionId: null,
      status: 'published',
    });
    expect(first?.source).toBe('---\ntitle: Riverside\ntype: area\n---\n\n');
    expect(await html('html/areas/riverside.html')).toContain('<h1>Riverside</h1>');
    // An existing page is kept as it is.
    expect(await html('html/areas/old-town.html')).toContain('Written by a resident.');
  });

  it('changes nothing when every area page matches, or there are no areas', async () => {
    const deps = makeDeps();
    expect(await syncAreaPages(deps)).toEqual({
      created: ['old-town', 'riverside'],
      renamed: [],
      skipped: [],
    });
    expect(await syncAreaPages(deps)).toEqual({ created: [], renamed: [], skipped: [] });
    const none = { ...deps, config: { ...deps.config, areas: [] } };
    expect(await syncAreaPages(none)).toEqual({ created: [], renamed: [], skipped: [] });
  });

  it('refuses an area page whose title is not the name in the configuration', async () => {
    const result = await submitRevision(makeDeps(), revision('old-town', areaPage('Downtown')));
    expect(result).toEqual({
      ok: false,
      errors: [`the title of an area page is the area's name in the configuration: "Old Town"`],
    });
  });

  it('gives the page the new name when the configuration renames an area', async () => {
    const deps = makeDeps();
    await submitRevision(
      deps,
      revision(
        'old-town',
        `---\n# Our oldest streets\ntitle: Old Town\ntype: area\ntags: [history]\n---\n\nText.`,
      ),
    );
    const before = await deps.repo.getPage('old-town');
    const renamed = {
      ...deps.config,
      areas: [{ slug: 'old-town', name: 'Historic Old Town' }, ...deps.config.areas.slice(1)],
    };
    await rebuildAll({ ...deps, config: renamed });

    const page = await deps.repo.getPage('old-town');
    expect(page?.title).toBe('Historic Old Town');
    const latest = await deps.repo.getRevision(page?.currentRevisionId ?? '');
    expect(latest).toMatchObject({
      authorId: 'system',
      parentRevisionId: before?.currentRevisionId,
      summary: 'Renamed to "Historic Old Town" in the configuration',
    });
    expect(latest?.source).toBe(
      '---\n# Our oldest streets\ntitle: Historic Old Town\ntype: area\ntags: [ history ]\n---\n\nText.',
    );
    expect(await html('html/recent.html')).toContain('Historic Old Town');
  });

  it('keeps an edit that someone published after the check, instead of replacing it', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('old-town', areaPage('Old Town', 'Got there first.')));
    const repo = deps.repo;
    // The check runs before the resident's page exists.
    const late = Object.assign(Object.create(repo) as typeof repo, {
      getPage: (slug: string) => (slug === 'old-town' ? Promise.resolve(null) : repo.getPage(slug)),
    });
    expect(await syncAreaPages({ ...deps, repo: late })).toEqual({
      created: ['riverside'],
      renamed: [],
      skipped: [{ slug: 'old-town', reason: 'someone else changed it first' }],
    });
    const page = await repo.getPage('old-town');
    const current = await repo.getRevision(page?.currentRevisionId ?? '');
    expect(current?.source).toContain('Got there first.');
  });

  it('skips a page it cannot rename, and rebuildAll still renders', async () => {
    const deps = makeDeps();
    await submitRevision(
      deps,
      revision(
        'old-town',
        source({ title: 'Old Town', type: 'area', location: '{ lat: 40.01, lng: -100.01 }' }),
      ),
    );
    // A smaller map leaves the page's location outside, so its next revision is refused.
    const config = {
      ...deps.config,
      areas: [{ slug: 'old-town', name: 'New Name' }],
      map: {
        ...deps.config.map,
        bounds: { sw: { lat: 39.95, lng: -100.05 }, ne: { lat: 40.005, lng: -99.95 } },
      },
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await rebuildAll({ ...deps, config });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('the page of area "old-town" keeps its old title'),
    );
    warn.mockRestore();
    expect((await deps.repo.getPage('old-town'))?.title).toBe('Old Town');
    expect(await html('html/areas/old-town.html')).toContain('<h1>New Name</h1>');
  });

  it('skips a page whose stored source has no frontmatter it can read', async () => {
    const deps = makeDeps();
    const page = {
      slug: 'old-town',
      title: 'Old Town',
      type: 'area' as const,
      tags: [],
      currentRevisionId: 'rev-raw',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await deps.repo.publishRevision(
      {
        ...revision('old-town', 'no frontmatter'),
        id: 'rev-raw',
        parentRevisionId: null,
        authorId: 'system',
        status: 'published',
        createdAt: page.createdAt,
        summary: '',
      },
      page,
      [],
    );
    const renamed = { ...deps.config, areas: [{ slug: 'old-town', name: 'New Name' }] };
    expect(await syncAreaPages({ ...deps, config: renamed })).toEqual({
      created: [],
      renamed: [],
      skipped: [{ slug: 'old-town', reason: 'its source has no readable frontmatter' }],
    });
  });

  it('reports an area whose page cannot be created', async () => {
    const deps = makeDeps();
    const bad = { ...deps.config, areas: [{ slug: 'Not A Slug', name: 'Bad' }] };
    await expect(syncAreaPages({ ...deps, config: bad })).rejects.toThrow(
      /Could not create the page of area "Not A Slug"/,
    );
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
    const result = await approveRevision(deps, id);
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
    await approveRevision(deps, id);
    expect(await approveRevision(deps, id)).toEqual({
      ok: false,
      errors: ['This edit is not waiting for review'],
    });
    expect(await approveRevision(deps, 'nope')).toMatchObject({ ok: false });
  });

  it('refuses an edit that no longer validates under the vocabulary', async () => {
    const { deps, id } = await pending();
    const vocabulary = { groups: [], placeTypes: [] };
    const result = await approveRevision({ ...deps, vocabulary }, id);
    expect(result).toMatchObject({ ok: false });
  });

  it('refuses an edit to a slug that the configuration now gives to an area', async () => {
    const { deps, id } = await pending(source({ title: "Lucky's Diner", type: 'place' }));
    const areaConfig = { ...deps.config, areas: [{ slug: 'luckys-diner', name: 'Diner Row' }] };
    expect(await approveRevision({ ...deps, config: areaConfig }, id)).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.stringContaining('its type must be area')]),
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
    expect(await approveRevision(racing, id)).toMatchObject({ ok: false, conflict: true });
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
    await expect(approveRevision(broken, id)).rejects.toThrow('disk full');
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
