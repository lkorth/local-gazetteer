import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import type { Photo } from '@local-gazetteer/core';
import { photoFilePath, photoFilePaths, photoLine, photoPath } from '@local-gazetteer/core';
import { RecordingPurger } from '@local-gazetteer/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublishDeps } from '../src/index.js';
import {
  D1PageRepository,
  R2HtmlStore,
  changePhoto,
  rebuildAll,
  remakePhotoSizes,
  renderQueued,
  submitRevision,
} from '../src/index.js';
import { RENDERS_PER_REQUEST } from '../src/publish.js';
import {
  admin,
  makeDeps,
  pauseAfter,
  pauseBefore,
  revision,
  source,
  waitingKeys,
} from './helpers.js';
import type { Visitor } from './http.js';
import { get, postForm, signedIn } from './http.js';
import { images, photoDeps, photos, storedFiles, upload, uploaded } from './photo-helpers.js';

// Photos in the text of pages (decision 0025).

afterEach(() => vi.restoreAllMocks());

const REMOVED = '<p class="photo-removed">This photo was removed</p>';
const WORDS = 'Four crooked elms';
const line = ({ id }: Pick<Photo, 'id'>) => photoLine({ id, description: WORDS });

const request = (overrides: Partial<PublishDeps> = {}) =>
  makeDeps({ newId: () => crypto.randomUUID(), ...overrides });
const park = (body: string, title = 'Elm Park') => source({ title, type: 'place' }, body);

async function publish(slug: string, body: string, title?: string, deps = request()) {
  const result = await submitRevision(deps, revision(slug, park(body, title)));
  expect(result).toMatchObject({ ok: true, status: 'published', waiting: [] });
}

const stored = async (path: string) =>
  (await new R2HtmlStore(env.CONTENT).get(`html${path}.html`))?.html ?? '';
const bodyOf = (html: string) => /<div class="page-body">(.*?)<\/div>/s.exec(html)?.[1] ?? '';
const shows = async (path: string, photo: Photo) =>
  (await stored(path)).includes(`/media/${photo.id}-800.webp `);
const now = async ({ id }: Photo) => (await photos().find(id)) as Photo;

async function decide(photo: Photo, action: string, visitor: Visitor) {
  const { version } = await now(photo);
  const response = await postForm(
    `/admin/photos/${photo.id}`,
    { action, reason: 'Not a place', version: String(version) },
    { visitor },
  );
  expect(response.status).toBe(303);
}

/** What the editor sends, for a page with only a title and a text. */
const edit = (slug: string, body: string, visitor: Visitor, action = 'publish') =>
  postForm(`/edit/${slug}`, { title: 'Elm Park', type: 'topic', body, action }, { visitor });

describe('a public photo in the text of a page', () => {
  it('shows there, and its page lists the page while it does', async () => {
    const photo = await uploaded(await signedIn('trusted', { name: 'Dot' }));
    await publish('elm-park', `Shade.\n\n${line(photo)}`);
    const page = await stored('/elm-park');
    expect(page).toContain(`<img src="/media/${photo.id}-1200.jpg"`);
    expect(page).toContain(`alt="${WORDS}"`);
    expect(page).toContain(`<a href="${photoPath(photo.id)}">Photo by Dot</a>`);
    const users = async () => (await stored(photoPath(photo.id))).includes('<a href="/elm-park">');
    expect(await users()).toBe(true);

    await publish('elm-park', `Shade.\n\n${line(photo)}`, 'Elm Garden');
    expect(await stored(photoPath(photo.id))).toContain('<a href="/elm-park">Elm Garden</a>');
    await publish('elm-park', 'Shade.', 'Elm Garden');
    expect(await users()).toBe(false);
  });

  it('is replaced by a block without a word about it while it is hidden', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const moderator = await signedIn('moderator');
    await publish('elm-park', `Shade. ${line(photo)}`);
    await publish('diner', `${line(photo)} Pie.`, 'Diner');
    await decide(photo, 'hide', moderator);
    for (const slug of ['elm-park', 'diner']) {
      expect(await stored(`/${slug}`), slug).toContain(REMOVED);
      expect(await stored(`/${slug}`), slug).not.toContain(WORDS);
      expect(await stored(`/${slug}`), slug).not.toContain(photo.id);
    }
    expect(await stored(photoPath(photo.id))).not.toContain('/elm-park');
    const moderated = await (await get(`/admin/photos/${photo.id}`, { visitor: moderator })).text();
    expect(moderated).toContain('<a href="/elm-park">Elm Park</a>');
    await decide(photo, 'show', moderator);
    expect(await shows('/elm-park', photo)).toBe(true);
    expect(await shows('/diner', photo)).toBe(true);
    expect(await waitingKeys()).toEqual([]);
  });

  it('is replaced for good after its uploader deleted it, also in old versions', async () => {
    const visitor = await signedIn('trusted');
    const photo = await uploaded(visitor);
    await publish('elm-park', line(photo));
    await publish('elm-park', 'Shade.');
    await publish('elm-park', `Shade. ${line(photo)}`);
    const ask = `/account/photos/${photo.id}/delete`;
    const question = await (await get(ask, { visitor })).text();
    expect(question).toContain('These pages show the photo.');
    expect(question).toContain('<a href="/elm-park">Elm Park</a>');
    expect((await postForm(ask, { version: '1' }, { visitor })).status).toBe(303);
    expect(bodyOf(await stored('/elm-park'))).toBe(`\n<p>Shade. </p>${REMOVED}\n`);

    const versions = await env.DB.prepare(
      "SELECT id, source FROM revisions WHERE page_slug = 'elm-park' ORDER BY rowid",
    ).all<{ id: string; source: string }>();
    const [first, without] = versions.results;
    const read = async (id = '') => (await get(`/edit/elm-park/revisions/${id}`)).text();
    const old = await read(first?.id);
    expect(old).toContain(`<h2>Photos in this version</h2>\n${REMOVED}`);
    // Revisions never change, and the page shows the changes of the source.
    expect(old).toContain(WORDS);
    expect(await read(without?.id)).not.toContain('Photos in this version');
  });

  it('is not searched for by the words of its line', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    await publish('elm-park', `Shade. ${line(photo)}`);
    const found = async (q: string) => (await get(`/search?q=${q}`)).text();
    expect(await found('shade')).toContain('href="/elm-park"');
    expect(await found('shade')).not.toMatch(/crooked|\/media\//);
    expect(await found('crooked')).not.toContain('href="/elm-park"');
  });

  it('changes with the sizes and with the name of its maker', async () => {
    const visitor = await signedIn('trusted', { name: 'Dot' });
    const photo = await uploaded(visitor);
    const other = await uploaded(visitor, {
      fields: { maker: 'other', author: 'Sam', license: 'Sam said yes' },
    });
    await env.DB.prepare("UPDATE photos SET widths = '[320]' WHERE id = ?").bind(photo.id).run();
    await publish('elm-park', line(photo));
    await publish('diner', line(other), 'Diner');
    expect(await shows('/elm-park', photo)).toBe(false);
    expect(await remakePhotoSizes(photoDeps(), images(), photo.id)).toBe(true);
    expect(await shows('/elm-park', photo)).toBe(true);

    const put = vi.spyOn(R2HtmlStore.prototype, 'put');
    await postForm('/account/name', { display_name: 'Dorothy' }, { visitor });
    const keys = put.mock.calls.map(([key]) => key);
    expect(keys).toContain('html/elm-park.html');
    expect(keys).not.toContain('html/diner.html');
    expect(await stored('/elm-park')).toContain('Photo by Dorothy');
  });

  it('is on the description page of an entry, and its page follows the entry', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const text = source({ title: 'Old Town', type: 'description' }, line(photo));
    await submitRevision(request(), revision('areas/old-town', text));
    expect(await shows('/areas/old-town', photo)).toBe(true);
    expect(await stored(photoPath(photo.id))).toContain('<a href="/areas/old-town">Old Town</a>');
    await decide(photo, 'hide', await signedIn('moderator'));
    expect(await stored('/areas/old-town')).toContain(REMOVED);
  });

  it('comes back the same after a full rebuild', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    await publish('elm-park', line(photo));
    const before = await stored('/elm-park');
    await rebuildAll(request());
    expect(await stored('/elm-park')).toBe(before);
  });

  it('costs no query of its own', async () => {
    const visitor = await signedIn('trusted');
    const all = [await uploaded(visitor), await uploaded(visitor), await uploaded(visitor)];
    const queries = async (slug: string, body: string) => {
      const prepare = vi.spyOn(env.DB, 'prepare');
      await publish(slug, body, slug);
      const count = prepare.mock.calls.filter(([sql]) => /FROM (page_)?photos/.test(sql)).length;
      prepare.mockRestore();
      return count;
    };
    const [first] = all as [Photo];
    // The page of each photo that a page gains is one more target, so these pages have them already.
    await publish('one', line(first), 'one');
    await publish('many', all.map(line).join('\n\n'), 'many');
    const one = await queries('one', `${line(first)} More.`);
    const many = await queries('many', `${[...all, ...all].map(line).join('\n\n')} More.`);
    expect(many).toBe(one);
  });

  it('is on more pages than one request renders: the others follow from the queue', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    await publish('elm-park', line(photo));
    const slugs = Array.from({ length: RENDERS_PER_REQUEST + 5 }, (_, i) => `p-${i}`);
    const { results } = await env.DB.prepare(
      "SELECT current_revision_id AS id FROM pages WHERE slug = 'elm-park'",
    ).all<{ id: string }>();
    await env.DB.batch(
      slugs.flatMap((slug) => [
        env.DB.prepare(
          `INSERT INTO pages (slug, title, type, current_revision_id, created_at, updated_at)
           VALUES (?1, ?1, 'topic', ?2, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
        ).bind(slug, results[0]?.id),
        env.DB.prepare('INSERT INTO page_photos (page_slug, photo_id) VALUES (?, ?)').bind(
          slug,
          photo.id,
        ),
      ]),
    );
    const outcome = await changePhoto(photoDeps(), photo, 'hide', {
      actorId: admin.id,
      reason: 'Not a place',
      region: null,
    });
    // The page of the photo and Elm Park come on top.
    expect(outcome).toMatchObject({ status: 'changed' });
    expect(await waitingKeys()).toHaveLength(slugs.length + 2 - RENDERS_PER_REQUEST);
    expect(await stored(photoPath(photo.id))).toContain('This photo was removed');
  });
});

describe('a photo that waits, in an edit that waits', () => {
  async function both() {
    const author = await signedIn('new', { name: 'Newcomer' });
    const photo = await uploaded(author);
    expect(photo.status).toBe('waiting');
    expect((await edit('elm-park', `Shade.\n\n- ${line(photo)}`, author)).status).toBe(200);
    const row = await env.DB.prepare(
      "SELECT id FROM revisions WHERE page_slug = 'elm-park'",
    ).first<{
      id: string;
    }>();
    return { author, photo, revisionId: row?.id ?? '' };
  }

  it('shows to the reviewer and to its author, and to nobody else', async () => {
    const { author, photo, revisionId } = await both();
    const reviewer = await signedIn('trusted');
    const queue = await (await get('/admin/review', { visitor: reviewer })).text();
    expect(queue).toContain('Photos that this edit adds');
    expect(queue).toContain(`src="/admin/photos/${photo.id}/1200.jpg"`);
    expect(queue).toContain(`<a href="/admin/photos/${photo.id}">Review this photo</a>`);
    const read = async (visitor: Visitor | null) =>
      (await get(`/edit/elm-park/revisions/${revisionId}`, { visitor })).text();
    expect(await read(author)).toContain(`src="/account/photos/${photo.id}/1200.jpg"`);
    expect(await read(reviewer)).toContain(`src="/admin/photos/${photo.id}/1200.jpg"`);
    for (const visitor of [null, await signedIn('new', { id: 'u-else' })]) {
      expect(await read(visitor)).not.toContain('Photos in this version');
      expect(await read(visitor)).not.toContain('<img');
    }
  });

  it('shows to the reviewer if its address is written with an entity', async () => {
    const author = await signedIn('new', { name: 'Newcomer' });
    const photo = await uploaded(author);
    const code = `&#${photo.id.charCodeAt(0)};`;
    const hidden = line(photo).replace(photo.id, `${code}${photo.id.slice(1)}`);
    expect((await edit('elm-park', `Shade.\n\n${hidden}`, author)).status).toBe(200);
    const reviewer = await signedIn('trusted');
    const queue = await (await get('/admin/review', { visitor: reviewer })).text();
    expect(queue).toContain(`src="/admin/photos/${photo.id}/1200.jpg"`);
  });

  it('leaves no trace on the page until someone approves it', async () => {
    const { photo, revisionId } = await both();
    const reviewer = await signedIn('trusted');
    await postForm(`/admin/review/${revisionId}`, { action: 'approve' }, { visitor: reviewer });
    expect(bodyOf(await stored('/elm-park')).trim()).toBe('<p>Shade.</p>');
    expect(await stored('/elm-park')).not.toMatch(new RegExp(`${photo.id}|${WORDS}|removed`));
    await decide(photo, 'approve', reviewer);
    expect(await shows('/elm-park', photo)).toBe(true);
    expect(await stored(photoPath(photo.id))).toContain('<a href="/elm-park">Elm Park</a>');
  });

  it('shows nothing to readers after a rejection, and its author sees why', async () => {
    const { author, photo, revisionId } = await both();
    const reviewer = await signedIn('trusted');
    await postForm(`/admin/review/${revisionId}`, { action: 'approve' }, { visitor: reviewer });
    const put = vi.spyOn(R2HtmlStore.prototype, 'put');
    await decide(photo, 'reject', reviewer);
    expect(put).not.toHaveBeenCalled();
    expect(bodyOf(await stored('/elm-park')).trim()).toBe('<p>Shade.</p>');
    const preview = await (await edit('elm-park', line(photo), author, 'preview')).text();
    expect(preview).toContain('A reviewer rejected this photo');
    expect(preview).not.toContain('There’s no photo to show');
  });
});

describe('the preview', () => {
  it('says the same about a photo that does not exist and one of someone else that waits', async () => {
    const photo = await uploaded(await signedIn('new'));
    const visitor = await signedIn('new', { id: 'u-else' });
    const none = { id: '0'.repeat(32) };
    const preview = async (of: Pick<Photo, 'id'>) =>
      (await (await edit('elm-park', line(of), visitor, 'preview')).text()).replaceAll(of.id, 'ID');
    const nothing = await preview(none);
    expect(nothing).toContain('<li><code>/media/ID</code></li>');
    expect(nothing).not.toContain('<img');
    expect(await preview(photo)).toBe(nothing);
  });

  it('does not stop anyone from saving a line without a photo', async () => {
    const visitor = await signedIn('trusted');
    const body = `Shade. ${line({ id: '0'.repeat(32) })}`;
    expect((await edit('elm-park', body, visitor)).status).toBe(303);
    expect(bodyOf(await stored('/elm-park')).trim()).toBe('<p>Shade. </p>');
  });

  it('shows the own photo that waits, with a note', async () => {
    const visitor = await signedIn('new');
    const photo = await uploaded(visitor);
    const preview = await (await edit('elm-park', line(photo), visitor, 'preview')).text();
    expect(preview).toContain(`src="/account/photos/${photo.id}/1200.jpg"`);
    expect(preview).toContain('This photo is waiting for review.');
  });
});

describe('the removal of a photo when its pages do not render', () => {
  const by = { actorId: admin.id, reason: 'Not a place', region: null };
  const storageDown = () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    return vi.spyOn(R2HtmlStore.prototype, 'put');
  };
  const fileTags = ({ id }: Photo) => photoFilePaths(id).map((path) => `path:${path}`);

  it.each(['hide', 'delete'] as const)('%s: takes the files away first', async (action) => {
    const photo = await uploaded(await signedIn('trusted'));
    await publish('elm-park', line(photo));
    const purger = new RecordingPurger();
    const before: { purged: string[]; files: string[] }[] = [];
    storageDown().mockImplementation(async () => {
      before.push({ purged: purger.calls.flat(), files: await storedFiles() });
      throw new Error('storage down');
    });
    const outcome = await changePhoto(photoDeps({ purger }), photo, action, by);
    expect(outcome).toMatchObject({ status: 'changed' });
    expect(before[0]?.purged).toEqual(expect.arrayContaining(fileTags(photo)));
    expect(before[0]?.files.length === 0).toBe(action === 'delete');
    expect(await waitingKeys()).toHaveLength(2);
  });

  it('purges the files from the queue too, also if the page of the photo fails', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    storageDown().mockRejectedValue(new Error('storage down'));
    const failing = { purgeTags: () => Promise.reject(new Error('no answer')) };
    await changePhoto(photoDeps({ purger: failing }), photo, 'hide', by);
    const purger = new RecordingPurger();
    await renderQueued(photoDeps({ purger }), { early: true });
    expect(purger.calls.flat()).toEqual(expect.arrayContaining(fileTags(photo)));
    expect(await waitingKeys()).toEqual([`html/media/${photo.id}.html`]);
  });
});

describe('a publish at the same moment as the removal of its photo', () => {
  const hide = (photo: Photo, deps = photoDeps()) =>
    changePhoto(deps, photo, 'hide', { actorId: admin.id, reason: 'x', region: null });

  async function expectRemoved(photo: Photo) {
    const page = await stored('/elm-park');
    expect(page).toContain(REMOVED);
    expect(page).not.toContain(photo.id);
    expect(await waitingKeys()).toEqual([]);
  }

  it('shows the block if the removal comes just before the page is stored', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const deps = request();
    const stop = pauseBefore(deps.repo, 'publishRevision');
    const work = submitRevision(deps, revision('elm-park', park(line(photo))));
    await stop.reachedBy(work);
    expect(await hide(photo)).toMatchObject({ status: 'changed', waiting: [] });
    stop.resume();
    expect(await work).toMatchObject({ ok: true });
    await expectRemoved(photo);
  });

  it('shows the block if the page is stored after the removal looked for pages', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const deps = photoDeps();
    const stop = pauseBefore(deps.photos, 'change');
    const work = hide(photo, deps);
    await stop.reachedBy(work);
    await publish('elm-park', line(photo));
    expect(await shows('/elm-park', photo)).toBe(true);
    stop.resume();
    expect(await work).toMatchObject({ status: 'changed', waiting: [] });
    await expectRemoved(photo);
  });

  it('shows the block if the page read the photo before the removal', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const deps = request();
    const stop = pauseAfter(deps.photos, 'inPage');
    const work = submitRevision(deps, revision('elm-park', park(line(photo))));
    await stop.reachedBy(work);
    expect(await hide(photo)).toMatchObject({ status: 'changed', waiting: [] });
    stop.resume();
    expect(await work).toMatchObject({ ok: true });
    await expectRemoved(photo);
  });

  it('stores nothing about the photo if the site never stops changing', async () => {
    const visitor = await signedIn('trusted');
    const photo = await uploaded(visitor);
    // The plan is stale every time.
    vi.spyOn(D1PageRepository.prototype, 'siteVersion').mockResolvedValue(-1);
    const response = await postForm(
      `/account/photos/${photo.id}/delete`,
      { version: '1' },
      { visitor },
    );
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('very busy right now');
    expect((await now(photo)).status).toBe('published');
  });
});

describe('a decision about a photo that readers never saw', () => {
  it('works while the site keeps changing, because no page shows the photo', async () => {
    const photo = await uploaded(await signedIn('new'));
    const reviewer = await signedIn('trusted');
    vi.spyOn(D1PageRepository.prototype, 'siteVersion').mockResolvedValue(-1);
    await decide(photo, 'reject', reviewer);
    expect((await now(photo)).status).toBe('rejected');
  });

  it('is refused if someone approved the photo in between', async () => {
    const author = await signedIn('new');
    const photo = await uploaded(author);
    const deps = photoDeps();
    const stop = pauseBefore(deps.photos, 'change');
    const work = changePhoto(deps, photo, 'delete-own', {
      actorId: photo.uploaderId,
      reason: '',
      region: null,
    });
    await stop.reachedBy(work);
    await publish('elm-park', line(photo));
    await decide(photo, 'approve', await signedIn('trusted'));
    stop.resume();
    expect(await work).toEqual({ status: 'conflict' });
    expect(await shows('/elm-park', photo)).toBe(true);
    expect((await get(photoFilePath(photo.id, { width: 320, format: 'webp' }))).status).toBe(200);
  });
});

describe('the form for a photo and the editor', () => {
  it('lead to each other only if the site takes photos', async () => {
    const visitor = await signedIn('trusted');
    const editor = async (bindings = env) =>
      (await get('/edit/elm-park', { visitor, bindings })).text();
    expect(await editor()).toMatch(/href="\/account\/photos\/new" target="_blank"/);
    expect(await editor({ ...env, IMAGES: undefined })).not.toContain('data-add-photo');
  });

  it('give the line after the upload, also if the page of the photo has to wait', async () => {
    const visitor = await signedIn('trusted');
    const photo = await uploaded(visitor);
    const own = await (await get(`/account/photos/${photo.id}`, { visitor })).text();
    expect(own).toContain(`value="![A park with old elms](/media/${photo.id})"`);

    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(R2HtmlStore.prototype, 'put').mockRejectedValue(new Error('storage down'));
    const saved = await upload(visitor, new Uint8Array(await (await fileOf(photo)).arrayBuffer()));
    expect(saved.status).toBe(200);
    const page = await saved.text();
    expect(page).toContain('Your photo is saved');
    expect(page).toMatch(/data-photo-line="published" value="!\[A park with old elms\]/);
  });
});

async function fileOf({ id }: Photo) {
  const object = await env.CONTENT.get(`media-originals/${id}`);
  if (!object) throw new Error('There is no original');
  return object;
}

describe('migration 0021 on a site with content', () => {
  it('finds the photos that pages name already', async () => {
    await reset();
    await applyD1Migrations(
      env.DB,
      env.TEST_MIGRATIONS.filter((m) => m.name < '0021'),
    );
    const [used, unused] = ['a', 'b'].map((letter) => letter.repeat(32)) as [string, string];
    const texts = {
      park: `![x](/media/${used})`,
      barn: `![x](/account/photos/${used}/800.webp)`,
      diner: 'Pie',
      mill: `A number: ${unused}`,
    };
    const statement = (sql: string, ...values: string[]) => env.DB.prepare(sql).bind(...values);
    await env.DB.batch([
      ...[used, unused].map((id) =>
        statement(
          `INSERT INTO photos (id, uploader_id, description, caption, width, height, widths, type,
             bytes, status, created_at) VALUES (?, 'system', 'x', '', 1, 1, '[320]', 'image/webp',
             1, 'waiting', 'a')`,
          id,
        ),
      ),
      ...Object.entries(texts).flatMap(([slug, text]) => [
        statement(
          `INSERT INTO revisions (id, page_slug, author_id, source, summary, status, created_at)
           VALUES (?1, ?1, 'system', ?2, '', 'published', 'a')`,
          slug,
          text,
        ),
        statement(
          `INSERT INTO pages (slug, title, type, current_revision_id, created_at, updated_at)
           VALUES (?1, ?1, 'topic', ?1, 'a', 'a')`,
          slug,
        ),
      ]),
    ]);
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    const { results } = await env.DB.prepare('SELECT page_slug, photo_id FROM page_photos').all();
    expect(results).toEqual(['barn', 'park'].map((slug) => ({ page_slug: slug, photo_id: used })));
  });
});
