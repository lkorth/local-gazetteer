import { env } from 'cloudflare:workers';
import type { Photo } from '@local-gazetteer/core';
import { findEntry, mainPhotoOf, photoFilePath, photoLine, photoPath } from '@local-gazetteer/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublishDeps } from '../src/index.js';
import {
  D1PageRepository,
  D1VocabularyRepository,
  R2HtmlStore,
  changePhoto,
  rebuildAll,
  renderQueued,
  retireEntry,
  saveEntry,
  submitRevision,
} from '../src/index.js';
import { admin, makeDeps, pauseAfter, pauseBefore, revision, waitingKeys } from './helpers.js';
import type { Visitor } from './http.js';
import { get, postForm, signedIn } from './http.js';
import { photoDeps, photos, uploaded } from './photo-helpers.js';

// The main photo of a page (decision 0026).

afterEach(() => vi.restoreAllMocks());

const REMOVED = '<p class="photo-removed">This photo was removed</p>';
const NONE = '0'.repeat(32);

const request = (overrides: Partial<PublishDeps> = {}) =>
  makeDeps({ newId: () => crypto.randomUUID(), ...overrides });
const line = ({ id }: Pick<Photo, 'id'>) => photoLine({ id, description: 'Crooked elms' });
const text = (id: string | null, body = 'Shade.', type = 'place', title = 'Elm Park') =>
  `---\ntitle: ${title}\ntype: ${type}\n${id ? `main_photo: ${photoPath(id)}\n` : ''}---\n\n${body}`;

async function publish(slug: string, source: string, deps = request()) {
  const result = await submitRevision(deps, revision(slug, source));
  expect(result).toMatchObject({ ok: true, status: 'published', waiting: [] });
}

const stored = async (path: string) =>
  (await new R2HtmlStore(env.CONTENT).get(`html${path}.html`))?.html ?? '';
const usersOf = async (photo: Photo) => (await stored(photoPath(photo.id))).includes('/elm-park');

async function decide(photo: Photo, action: string, visitor: Visitor) {
  const version = String((await photos().find(photo.id))?.version);
  const sent = { action, reason: 'Not a place', version };
  expect((await postForm(`/admin/photos/${photo.id}`, sent, { visitor })).status).toBe(303);
}

const edit = (visitor: Visitor, fields: Record<string, string>, slug = 'elm-park') =>
  postForm(
    `/edit/${slug}`,
    { title: 'Elm Park', type: 'topic', body: 'Shade.', action: 'publish', ...fields },
    { visitor },
  );
const revisions = async (slug = 'elm-park') =>
  (
    await env.DB.prepare(
      'SELECT id, source, status FROM revisions WHERE page_slug = ? ORDER BY rowid',
    )
      .bind(slug)
      .all<{ id: string; source: string; status: string }>()
  ).results;

/** Everything on a stored page that other sites and programs read. */
const FOR_OTHERS = /og:image|summary_large_image|ImageObject/;

describe('a public main photo', () => {
  it('is at the top of the page, in the preview of a link and in the structured data', async () => {
    const photo = await uploaded(await signedIn('trusted', { name: 'Dot' }));
    await publish('elm-park', text(photo.id));
    const page = await stored('/elm-park');
    expect(page).toContain(`<img src="/media/${photo.id}-1200.jpg"`);
    expect(page).toContain(`<a href="${photoPath(photo.id)}">Photo by Dot</a>`);
    expect(page).toMatch(/og:image" content="https:\/\/[^"]+-1200\.jpg"/);
    expect(page).toContain('"image":{"@type":"ImageObject"');
  });

  it('shows on the page that recent changes links to for the edit that chose it', async () => {
    const photo = await uploaded(await signedIn('trusted', { name: 'Dot' }));
    await publish('elm-park', text(null));
    await publish('elm-park', text(photo.id));
    // Both edits have the time of the test clock, so their order on the page says nothing.
    const edit = await env.DB.prepare('SELECT current_revision_id FROM pages WHERE slug = ?')
      .bind('elm-park')
      .first<string>('current_revision_id');
    const link = `/edit/elm-park/revisions/${edit}`;
    expect(await stored('/recent')).toContain(`<a class="change-link" href="${link}">`);
    const change = await (await get(link)).text();
    expect(change).toContain('<p>Main photo:</p>');
    expect(change).toContain(`/media/${photo.id}-`);
  });

  it('has structured data on its own page only while everyone may see it', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    await publish('elm-park', text(photo.id));
    expect(await stored(photoPath(photo.id))).toContain('"@type":"ImageObject"');
    await decide(photo, 'hide', await signedIn('moderator'));
    expect(await stored(photoPath(photo.id))).not.toMatch(FOR_OTHERS);
  });

  it('makes the page of the photo stale when a page gains, renames or loses it', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    await publish('elm-park', text(photo.id));
    expect(await usersOf(photo)).toBe(true);
    await publish('elm-park', text(photo.id, 'Shade.', 'place', 'Elm Garden'));
    expect(await stored(photoPath(photo.id))).toContain('<a href="/elm-park">Elm Garden</a>');
    // The photo moves into the text, so the page still has it.
    await publish('elm-park', text(null, line(photo)));
    expect(await usersOf(photo)).toBe(true);
    await publish('elm-park', text(null));
    expect(await usersOf(photo)).toBe(false);
    expect(await stored('/elm-park')).not.toMatch(FOR_OTHERS);
  });

  it('shows once if it is in the text too', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    await publish('elm-park', text(photo.id, `Shade.\n\n${line(photo)}`));
    const page = await stored('/elm-park');
    expect(page.match(/<figure/g)).toHaveLength(1);
    expect(page).toContain('<figure class="main-photo">');
    await decide(photo, 'hide', await signedIn('moderator'));
    expect((await stored('/elm-park')).split(REMOVED)).toHaveLength(2);
  });

  it('is on the listing that shows a description page', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    await publish('areas/old-town', text(photo.id, 'Streets.', 'description', 'Old Town'));
    expect(await stored('/areas/old-town')).toContain('<figure class="main-photo">');
    await decide(photo, 'hide', await signedIn('moderator'));
    expect(await stored('/areas/old-town')).toContain(REMOVED);
    expect(await stored('/areas/old-town')).not.toMatch(FOR_OTHERS);
  });

  it('describes a listing with the start of its description page, after each edit', async () => {
    const described = (body: string) => text(null, body, 'description', 'Old Town');
    for (const words of ['The first streets.', 'The streets around the square.']) {
      await publish('areas/old-town', described(words));
      expect(await stored('/areas/old-town')).toContain(
        `<meta name="description" content="${words}">`,
      );
    }
  });

  it('goes with the entry of a description page, and comes back with it', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    await publish('areas/old-town', text(photo.id, 'Streets.', 'description', 'Old Town'));
    const lists = async () =>
      (await stored(photoPath(photo.id))).includes('<a href="/areas/old-town">Old Town</a>');
    expect(await lists()).toBe(true);

    const vocabularies = new D1VocabularyRepository(env.DB);
    const change = () => ({ actorId: admin.id, now: new Date(), newId: () => crypto.randomUUID() });
    const area = async () => {
      const { vocabulary, version } = await vocabularies.loadForChange();
      const found = findEntry(vocabulary, 'areas/old-town');
      if (!found) throw new Error('no such area');
      const entryVersion = (await vocabularies.version(found.entry)) ?? '';
      const deps = { publish: request({ vocabulary }), vocabulary: vocabularies, version };
      return { found, entryVersion, deps };
    };
    const used = await area();
    await retireEntry(used.deps, used.found, null, used.entryVersion, change());
    await renderQueued((await area()).deps.publish);
    expect(await waitingKeys()).toEqual([]);
    expect(await lists()).toBe(false);
    expect(await stored('/areas/old-town')).not.toMatch(FOR_OTHERS);

    const retired = await area();
    const { entry } = retired.found;
    await saveEntry(retired.deps, retired.found, entry, retired.entryVersion, change());
    await renderQueued((await area()).deps.publish);
    expect(await waitingKeys()).toEqual([]);
    expect(await lists()).toBe(true);
    expect(await stored('/areas/old-town')).toContain('<figure class="main-photo">');
    expect(await stored('/areas/old-town')).toMatch(FOR_OTHERS);
  });

  it('changes with the name of its maker, and stays the same in a full rebuild', async () => {
    const visitor = await signedIn('trusted', { name: 'Dot' });
    const photo = await uploaded(visitor);
    await publish('elm-park', text(photo.id));
    const before = await stored('/elm-park');
    await rebuildAll(request());
    expect(await stored('/elm-park')).toBe(before);
    await postForm('/account/name', { display_name: 'Dorothy' }, { visitor });
    const page = await stored('/elm-park');
    expect(page).toContain('Photo by Dorothy');
    expect(page).toContain('"creator":{"@type":"Person","name":"Dorothy"}');
  });

  it('is in no list and not in the data of the map, and its words are not in the search', async () => {
    const photo = await uploaded(await signedIn('trusted'), {
      fields: { description: 'A crooked gazebo' },
    });
    const source = text(photo.id).replace('type: place', 'type: place\narea: old-town');
    await publish('elm-park', source);
    for (const path of ['/index', '/recent', '/areas/old-town'])
      expect(await stored(path), path).not.toContain(photo.id);
    expect(await (await get('/map/places.geojson')).text()).not.toContain(photo.id);
    const found = async (q: string) => (await get(`/search?q=${q}`)).text();
    expect(await found('shade')).toContain('href="/elm-park"');
    expect(await found('gazebo')).not.toContain('href="/elm-park"');
  });
});

describe('the main photo in the search results', () => {
  // The edge cache outlives a test, and it keeps an answer for a minute, so each search is new.
  let count = 0;
  const found = async (word: string) =>
    (await get(`/search?q=${word}&area=none-${count++}`)).text();
  const item = (html: string, slug: string) =>
    new RegExp(`<li[^>]*>(?:<div>)?<a href="/${slug}">.*?</li>`, 's').exec(html)?.[0] ?? '';

  it('is a small picture without words or a link of its own', async () => {
    const visitor = await signedIn('trusted');
    const [main, other] = [await uploaded(visitor), await uploaded(visitor)];
    await publish('elm-park', text(main.id, `Shade.\n\n${line(other)}`));
    await publish('oak-park', text(null, `Shade.\n\n${line(other)}`));
    const html = await found('shade');
    const result = item(html, 'elm-park');
    expect(result).toContain(`srcset="/media/${main.id}-320.webp"`);
    expect(result).toContain(`src="/media/${main.id}-1200.jpg"`);
    expect(result).toContain('alt=""');
    expect(result.match(/<a /g)).toHaveLength(1);
    // A photo in the text is not the main one.
    expect(item(html, 'oak-park')).toMatch(/^<li><a /);
    expect(html).not.toContain(other.id);
    // It goes with the next edit.
    await publish('elm-park', text(null, `Shade.\n\n${line(main)}`));
    expect(await found('shade')).not.toContain(main.id);
  });

  it('is there only while the photo is public', async () => {
    const photo = await uploaded(await signedIn('new'));
    const moderator = await signedIn('moderator');
    await publish('elm-park', text(photo.id));
    const shows = async () => {
      const html = await found('shade');
      expect(html).toContain('href="/elm-park"');
      return html.includes(photo.id);
    };
    expect(await shows()).toBe(false);
    for (const [action, isShown] of [
      ['approve', true],
      ['hide', false],
      ['show', true],
    ] as const) {
      await decide((await photos().find(photo.id))!, action, moderator);
      expect(await shows(), action).toBe(isShown);
    }
    await decide((await photos().find(photo.id))!, 'delete', await signedIn('admin'));
    expect(await shows()).toBe(false);
  });

  it('is not in the suggestions or among similar pages', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    await publish('elm-park', text(photo.id));
    const suggestions = await (await get('/search/suggest?q=elm')).text();
    expect(suggestions).toContain('elm-park');
    expect(suggestions).not.toContain(photo.id);
    const similar = await get('/edit?title=Elm+Parks', { visitor: await signedIn('new') });
    const html = await similar.text();
    expect(html).toContain('Is it one of these?');
    expect(html).not.toContain(photo.id);
  });

  it('comes to pages from before migration 0022 with a full rebuild', async () => {
    const visitor = await signedIn('trusted');
    const [main, other] = [await uploaded(visitor), await uploaded(visitor)];
    await publish('elm-park', text(main.id, `Shade.\n\n${line(other)}`));
    await env.DB.prepare('UPDATE page_photos SET is_main = 0').run();
    expect(await found('shade')).not.toContain('<picture');
    await rebuildAll(request());
    const html = await found('shade');
    expect(html).toContain(main.id);
    expect(html).not.toContain(other.id);
  });

  it('is only one for each page, and a full rebuild corrects a wrong mark', async () => {
    const visitor = await signedIn('trusted');
    const [main, other] = [await uploaded(visitor), await uploaded(visitor)];
    await publish('elm-park', text(main.id, `Shade.\n\n${line(other)}`));
    await publish('oak-park', text(null, `Shade.\n\n${line(other)}`));
    const mark = (photo: Photo) =>
      env.DB.prepare('UPDATE page_photos SET is_main = 1 WHERE photo_id = ?').bind(photo.id).run();
    await expect(mark(other)).rejects.toThrow('UNIQUE');
    await env.DB.prepare('UPDATE page_photos SET is_main = 0').run();
    await mark(other);
    await rebuildAll(request());
    const html = await found('shade');
    expect(item(html, 'elm-park')).toContain(main.id);
    expect(html).not.toContain(other.id);
  });

  it.each(['another photo', 'no photo'])(
    'stays the one of a publish during a rebuild, with %s',
    async (kind) => {
      const visitor = await signedIn('trusted');
      const [before, after] = [await uploaded(visitor), await uploaded(visitor)];
      const both = `Shade.\n\n${line(before)}\n\n${line(after)}`;
      await publish('elm-park', text(before.id, both));
      // The rebuild has read the old source, and writes after the publish.
      const db = new Proxy(env.DB, {
        get(target, property) {
          const value: unknown = Reflect.get(target, property, target);
          if (property !== 'batch') return typeof value === 'function' ? value.bind(target) : value;
          return async (statements: D1PreparedStatement[]) => {
            await publish('elm-park', text(kind === 'no photo' ? null : after.id, both));
            return target.batch(statements);
          };
        },
      });
      await new D1PageRepository(db).rebuildSearchIndex();
      const html = await found('shade');
      expect(html).not.toContain(before.id);
      expect(html.includes(after.id)).toBe(kind === 'another photo');
    },
  );

  it('costs no query for each result, and keeps the order', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    await publish('elm-park', text(photo.id, 'Shade.'));
    await publish('shade', text(photo.id, 'Trees.', 'place', 'Shade'));
    await publish('shade-garden', text(null, 'Trees.', 'place', 'Shade Garden'));
    const repo = new D1PageRepository(env.DB);
    const prepare = vi.spyOn(env.DB, 'prepare');
    const results = await repo.search('"shade"*', 'shade', {}, 10, { photos: true });
    expect(prepare).toHaveBeenCalledTimes(1);
    prepare.mockRestore();
    expect(results.map(({ page, photo }) => [page.slug, photo?.id])).toEqual([
      ['shade', photo.id],
      ['shade-garden', undefined],
      ['elm-park', photo.id],
    ]);
    const without = await repo.search('"shade"*', 'shade', {}, 10);
    expect(without).toEqual(results.map(({ photo: _, ...result }) => result));
    expect(await repo.search('"shade"*', 'shade', {}, 1, { photos: true })).toHaveLength(1);
  });
});

describe('the removal of a main photo', () => {
  it.each(['hide', 'delete'])('%s: leaves only the block', async (action) => {
    const photo = await uploaded(await signedIn('trusted'));
    const by = await signedIn(action === 'delete' ? 'admin' : 'moderator');
    await publish('elm-park', text(photo.id));
    const asked = await (await get(`/admin/photos/${photo.id}`, { visitor: by })).text();
    expect(asked).toContain('<a href="/elm-park">Elm Park</a>');
    await decide(photo, action, by);
    const page = await stored('/elm-park');
    expect(page).toContain(REMOVED);
    expect(page).not.toContain(photo.id);
    expect(page).not.toMatch(FOR_OTHERS);
    expect(await waitingKeys()).toEqual([]);
    if (action === 'delete') return;
    await decide(photo, 'show', by);
    expect(await stored('/elm-park')).toMatch(FOR_OTHERS);
  });

  it('warns the uploader, and old versions show the block too', async () => {
    const visitor = await signedIn('trusted');
    const photo = await uploaded(visitor);
    await publish('elm-park', text(photo.id));
    await publish('elm-park', text(null));
    await publish('elm-park', text(photo.id, 'Shade again.'));
    const ask = `/account/photos/${photo.id}/delete`;
    expect(await (await get(ask, { visitor })).text()).toContain('<a href="/elm-park">');
    expect((await postForm(ask, { version: '1' }, { visitor })).status).toBe(303);
    const [first, second] = await revisions();
    const read = async (id = '') => (await get(`/edit/elm-park/revisions/${id}`)).text();
    expect(await read(first?.id)).toContain(`<p>Main photo:</p>\n${REMOVED}`);
    expect(await read(second?.id)).not.toContain('Photos in this version');
  });

  const hide = (photo: Photo, deps = photoDeps()) =>
    changePhoto(deps, photo, 'hide', { actorId: admin.id, reason: 'x', region: null });

  it('wins over a publish that read the photo before', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const deps = request();
    const stop = pauseAfter(deps.photos, 'inPage');
    const work = submitRevision(deps, revision('elm-park', text(photo.id)));
    await stop.reachedBy(work);
    expect(await hide(photo)).toMatchObject({ status: 'changed', waiting: [] });
    stop.resume();
    expect(await work).toMatchObject({ ok: true });
    expect(await stored('/elm-park')).toContain(REMOVED);
    expect(await stored('/elm-park')).not.toContain(photo.id);
  });

  it('finds a page that gets the photo after it looked for pages', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const deps = photoDeps();
    const stop = pauseBefore(deps.photos, 'change');
    const work = hide(photo, deps);
    await stop.reachedBy(work);
    await publish('elm-park', text(photo.id));
    stop.resume();
    expect(await work).toMatchObject({ status: 'changed', waiting: [] });
    expect(await stored('/elm-park')).toContain(REMOVED);
    expect(await stored('/elm-park')).not.toMatch(FOR_OTHERS);
  });
});

describe('a main photo that waits', () => {
  async function both() {
    const author = await signedIn('new', { name: 'Newcomer' });
    const photo = await uploaded(author);
    const response = await edit(author, { main_photo: photoPath(photo.id), type: 'place' });
    expect(response.status).toBe(200);
    const [waiting] = await revisions();
    return { author, photo, revisionId: waiting?.id ?? '' };
  }

  it('shows to the reviewer and to its author, and to nobody else', async () => {
    const { author, photo, revisionId } = await both();
    const reviewer = await signedIn('trusted');
    const queue = await (await get('/admin/review', { visitor: reviewer })).text();
    expect(queue).toContain('Photos that this edit adds');
    expect(queue).toContain(`<img src="/admin/photos/${photo.id}/1200.jpg"`);
    expect(queue).toContain(`<a href="/admin/photos/${photo.id}">Review this photo</a>`);
    const read = async (visitor: Visitor | null) =>
      (await get(`/edit/elm-park/revisions/${revisionId}`, { visitor })).text();
    expect(await read(author)).toContain(`<img src="/account/photos/${photo.id}/1200.jpg"`);
    for (const visitor of [null, await signedIn('new', { id: 'u-else' })])
      expect(await read(visitor)).not.toMatch(/Photos in this version|<img/);
  });

  it('leaves no trace on the page until someone approves it', async () => {
    const { photo, revisionId } = await both();
    const reviewer = await signedIn('trusted');
    await postForm(`/admin/review/${revisionId}`, { action: 'approve' }, { visitor: reviewer });
    const page = await stored('/elm-park');
    expect(page).toContain('<p>Shade.</p>');
    expect(page).not.toMatch(new RegExp(`${photo.id}|main-photo|removed|${FOR_OTHERS.source}`));
    await decide(photo, 'approve', reviewer);
    expect(await stored('/elm-park')).toContain('<figure class="main-photo">');
    expect(await stored('/elm-park')).toMatch(FOR_OTHERS);
    expect(await usersOf(photo)).toBe(true);
  });

  it('leaves no trace after a rejection, and the editor tells its author', async () => {
    const { author, photo, revisionId } = await both();
    const reviewer = await signedIn('trusted');
    await postForm(`/admin/review/${revisionId}`, { action: 'approve' }, { visitor: reviewer });
    await decide(photo, 'reject', reviewer);
    await rebuildAll(request());
    expect(await stored('/elm-park')).not.toMatch(/main-photo|photo-removed|og:image/);
    const editor = await (await get('/edit/elm-park', { visitor: author })).text();
    expect(editor).toContain('A reviewer rejected this photo');
    expect(editor).toContain('Choose another main photo, or none.');
  });

  it('looks to a stranger like a photo that does not exist, and saving works', async () => {
    const { photo } = await both();
    const stranger = await signedIn('trusted', { id: 'u-else' });
    // Trusted people review photos, so this one is new.
    const other = await signedIn('new', { id: 'u-other' });
    const preview = async (id: string) =>
      (
        await (
          await edit(other, { main_photo_address: photoPath(id), action: 'preview' }, 'oak-park')
        ).text()
      ).replaceAll(id, 'ID');
    const nothing = await preview(NONE);
    expect(nothing).toContain('<li><code>/media/ID</code></li>');
    expect(nothing).toMatch(/name="main_photo_address"[^>]* value="\/media\/ID"/);
    expect(await preview(photo.id)).toBe(nothing);
    const saved = await edit(stranger, { main_photo_address: photoPath(NONE) }, 'oak-park');
    expect(saved.status).toBe(303);
    expect(await stored('/oak-park')).not.toMatch(/main-photo|og:image/);
  });
});

describe('the choice in the editor', () => {
  const chosen = (html: string) =>
    [...html.matchAll(/name="main_photo" value="([^"]*)" checked/g)].map(([, value]) => value);

  it('offers the photos of the text, keeps the choice, and takes it off again', async () => {
    const visitor = await signedIn('trusted');
    const [one, two] = [await uploaded(visitor), await uploaded(visitor)];
    await publish('elm-park', text(null, `${line(one)}\n\n${line(two)}`, 'topic'));
    const editor = async () => (await get('/edit/elm-park', { visitor })).text();
    const before = await editor();
    expect(chosen(before)).toEqual(['']);
    for (const { id } of [one, two])
      expect(before).toContain(`name="main_photo" value="${photoPath(id)}"`);
    const base = /name="base_revision_id" value="([^"]+)"/.exec(before)?.[1] ?? '';
    const body = `${line(one)}\n\n${line(two)}`;
    const save = { body, base_revision_id: base, main_photo: photoPath(two.id) };
    expect((await edit(visitor, save)).status).toBe(303);
    expect(chosen(await editor())).toEqual([photoPath(two.id)]);
    const [, saved] = await revisions();
    expect(mainPhotoOf(saved?.source ?? '')).toBe(two.id);
    const again = { body, base_revision_id: saved?.id ?? '', main_photo: '' };
    expect((await edit(visitor, again)).status).toBe(303);
    expect(chosen(await editor())).toEqual(['']);
  });

  it('is not lost with a problem, a conflict or an old session', async () => {
    const visitor = await signedIn('trusted');
    const photo = await uploaded(visitor);
    const main_photo = photoPath(photo.id);
    const problem = await edit(visitor, { main_photo, title: '' });
    expect(problem.status).toBe(422);
    expect(chosen(await problem.text())).toEqual([main_photo]);

    await publish('elm-park', text(null));
    const conflict = await edit(visitor, { main_photo });
    expect(conflict.status).toBe(409);
    expect(chosen(await conflict.text())).toEqual([main_photo]);
    const signedOut = await postForm(
      '/edit/elm-park',
      { title: 'Elm Park', type: 'topic', body: 'Shade.', main_photo, action: 'publish' },
      { visitor: null },
    );
    expect(signedOut.status).toBe(401);
    expect(chosen(await signedOut.text())).toEqual([main_photo]);
  });

  it('stays below a pasted photo, so emptying the field returns to it', async () => {
    const visitor = await signedIn('trusted');
    const [one, two] = [await uploaded(visitor), await uploaded(visitor)];
    await publish('elm-park', text(one.id, 'Shade.', 'topic'));
    const [base] = await revisions();
    const main_photo = photoPath(one.id);
    const send = (fields: Record<string, string>) =>
      edit(visitor, { base_revision_id: base?.id ?? '', main_photo, ...fields });
    const field = (html: string) =>
      /name="main_photo_address"[^>]* value="([^"]*)"/.exec(html)?.[1];

    const problem = await send({ main_photo_address: 'the mill' });
    expect(problem.status).toBe(422);
    const wrong = await problem.text();
    expect([chosen(wrong), field(wrong)]).toEqual([[main_photo], 'the mill']);

    const preview = await send({ main_photo_address: photoPath(two.id), action: 'preview' });
    const shown = await preview.text();
    expect([chosen(shown), field(shown)]).toEqual([[main_photo], photoPath(two.id)]);
    expect(shown).toContain(
      `<figure class="main-photo">\n<picture><source type="image/webp" srcset="/media/${two.id}-320.webp`,
    );

    // The photo of the published page stays an option after "No main photo" too.
    const without = await (await send({ main_photo: '', action: 'preview' })).text();
    expect(chosen(without)).toEqual(['']);
    expect(without).toContain(`name="main_photo" value="${main_photo}"`);

    expect((await send({ title: 'Elm Garden', main_photo_address: '' })).status).toBe(303);
    expect(mainPhotoOf((await revisions())[1]?.source ?? '')).toBe(one.id);
  });

  it('comes from the source in one form only, so no page has a photo that it hides', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const address = photoPath(photo.id);
    const code = `%${photo.id.charCodeAt(0).toString(16)}`;
    for (const other of [
      address.replace(photo.id, code + photo.id.slice(1)),
      address.replace('media', '%6dedia'),
      photoFilePath(photo.id, { width: 800, format: 'webp' }),
    ]) {
      const result = await submitRevision(
        request(),
        revision('elm-park', text(photo.id).replace(address, other)),
      );
      expect(result, other).toMatchObject({ ok: false });
    }
    expect(await usersOf(photo)).toBe(false);
  });

  it('comes back when someone restores an old version', async () => {
    const visitor = await signedIn('trusted');
    const photo = await uploaded(visitor);
    await publish('elm-park', text(photo.id));
    await publish('elm-park', text(null));
    const [first, second] = await revisions();
    const restored = await postForm(
      `/edit/elm-park/revisions/${first?.id}/restore`,
      { base_revision_id: second?.id ?? '' },
      { visitor },
    );
    expect(restored.status).toBe(303);
    expect(await stored('/elm-park')).toContain('<figure class="main-photo">');
  });

  it('waits for a moderator on a protected page', async () => {
    const visitor = await signedIn('trusted');
    const moderator = await signedIn('moderator');
    const photo = await uploaded(visitor);
    await publish('elm-park', text(null));
    await postForm(
      '/admin/protected/elm-park',
      { needs_approval: 'true', reason: 'Edit war', version: '' },
      { visitor: moderator },
    );
    const [base] = await revisions();
    const sent = await edit(visitor, {
      type: 'place',
      main_photo: photoPath(photo.id),
      base_revision_id: base?.id ?? '',
    });
    expect(sent.status).toBe(200);
    expect(await stored('/elm-park')).not.toContain(photo.id);
    const [, waiting] = await revisions();
    expect(waiting?.status).toBe('pending');
    await postForm(`/admin/review/${waiting?.id}`, { action: 'approve' }, { visitor: moderator });
    expect(await stored('/elm-park')).toContain('<figure class="main-photo">');
  });

  it('is there on a site that takes no photos only if the page has one', async () => {
    const visitor = await signedIn('trusted');
    const photo = await uploaded(visitor);
    const bindings = { ...env, IMAGES: undefined };
    const editor = async () => (await get('/edit/elm-park', { visitor, bindings })).text();
    expect(await editor()).not.toContain('main_photo');
    await publish('elm-park', text(photo.id));
    expect(chosen(await editor())).toEqual([photoPath(photo.id)]);
    expect(await editor()).not.toContain('Add a main photo');
  });
});
