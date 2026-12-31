import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import type { Photo, PhotoDetails } from '@local-gazetteer/core';
import {
  PHOTO_STATUSES,
  StalePlanError,
  cleanPhoto,
  photoLine,
  photoPath,
} from '@local-gazetteer/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NewPhotoDetails, PhotoStoreDeps } from '../src/index.js';
import {
  changePhoto,
  correctPhoto,
  renderQueued,
  storePhoto,
  submitRevision,
} from '../src/index.js';
import { admin, pauseBefore, revision, source, waitingKeys } from './helpers.js';
import { get, postForm, signedIn } from './http.js';
import {
  images,
  photoDeps,
  photos,
  picture,
  rowsIn,
  storedFiles,
  upload,
  uploaded,
} from './photo-helpers.js';

// The web address of an original, and corrections of what the site says about a photo
// (decision 0024).

afterEach(() => vi.restoreAllMocks());

const SOURCE = 'https://maps.example/sheets/4';
const MAP = {
  description: 'A map of eight blocks',
  caption: 'Sheet 4',
  maker: 'other',
  author: 'Crane Maps',
  license: 'Public domain',
};

async function stored(id: string): Promise<Photo> {
  const photo = await photos().find(id);
  if (!photo) throw new Error(`There is no photo ${id}`);
  return photo;
}

/** The row as it is, with what the repository leaves out. */
const row = (id: string) => env.DB.prepare('SELECT * FROM photos WHERE id = ?').bind(id).first();

const corrections = async () =>
  (
    await env.DB.prepare(
      "SELECT actor_id, target, detail FROM audit_log WHERE action = 'photo.correct' ORDER BY rowid",
    ).all<{ actor_id: string; target: string; detail: string }>()
  ).results;

const siteVersion = () => env.DB.prepare('SELECT version FROM site_version').first('version');

/** The page as it is stored. The copy at the edge can be older. */
const storedPage = async (key: string) => (await (await env.CONTENT.get(key))?.text()) ?? '';

const correct = (
  id: string,
  changes: Partial<PhotoDetails>,
  { actorId = 'system', deps = photoDeps() }: { actorId?: string; deps?: PhotoStoreDeps } = {},
) => correctPhoto(env.DB, deps, { id, changes, actorId });

async function publish(slug: string, body: string, mainPhoto?: Photo): Promise<void> {
  const fields = {
    title: slug,
    type: 'topic',
    ...(mainPhoto ? { main_photo: photoPath(mainPhoto.id) } : {}),
  };
  const result = await submitRevision(photoDeps(), revision(slug, source(fields, body)));
  if (!result.ok) throw new Error(result.errors.join('; '));
}

const moderate = (photo: Photo, action: string) =>
  changePhoto(photoDeps(), photo, action as 'hide', {
    actorId: admin.id,
    reason: 'A reason',
    region: null,
  });

describe('the web address of an original', () => {
  it('comes from the form, and the page of the photo links to it', async () => {
    const photo = await uploaded(await signedIn(), { fields: { ...MAP, sourceUrl: ` ${SOURCE}` } });
    expect(photo).toMatchObject({ author: 'Crane Maps', sourceUrl: SOURCE });
    const page = await (await get(photoPath(photo.id))).text();
    expect(page).toContain('<h1>By Crane Maps</h1>');
    expect(page).toContain(`<dt>Source</dt><dd><a href="${SOURCE}" rel="nofollow ugc noopener"`);
  });

  it('is ignored for an own photo, whatever the hidden field still has', async () => {
    const fields = { sourceUrl: 'javascript:alert(1)' };
    expect(await uploaded(await signedIn(), { fields })).toMatchObject({
      author: null,
      sourceUrl: null,
    });
  });

  it('gives everything back if there is a problem with it', async () => {
    const fields = { ...MAP, sourceUrl: 'javascript:alert("1")' };
    const response = await upload(await signedIn(), await picture(), { fields });
    expect(response.status).toBe(422);
    const page = await response.text();
    expect(page).toContain('Enter the full web address of the original');
    expect(page).toContain('value="javascript:alert(&quot;1&quot;)"');
    for (const text of [MAP.description, MAP.caption, MAP.author, MAP.license])
      expect(page).toContain(text);
    expect(await rowsIn('photos')).toBe(0);
  });

  it('comes from a script too, with the same rule', async () => {
    const cleaned = cleanPhoto(await picture());
    if (!cleaned.ok) throw new Error(cleaned.problem);
    const { description, caption, author, license } = MAP;
    const details: NewPhotoDetails = { description, caption, author, license, licenseUrl: null };
    const store = (more: Partial<PhotoDetails>) =>
      storePhoto(photoDeps(), images(), cleaned.photo, { ...details, ...more }, admin);
    for (const sourceUrl of ['javascript:alert(1)', '/media/1', 'https://sam:pw@maps.example/'])
      await expect(store({ sourceUrl })).rejects.toThrow(/web address of the original/);
    await expect(store({ author: null, sourceUrl: SOURCE })).rejects.toThrow(/by someone else/);
    // The other details have the rules of the form too.
    await expect(store({ licenseUrl: 'javascript:alert(1)' })).rejects.toThrow(
      /web address of the license/,
    );
    await expect(store({ author: '' })).rejects.toThrow('Enter the maker’s name.');
    await expect(store({ license: null })).rejects.toThrow(/Name the photo’s license/);
    const makes = vi.fn();
    const watched = { input: makes } as unknown as ImagesBinding;
    const wrong = { ...details, author: '' };
    await expect(storePhoto(photoDeps(), watched, cleaned.photo, wrong, admin)).rejects.toThrow();
    expect(makes).not.toHaveBeenCalled();
    expect(await storedFiles()).toEqual([]);
    expect(await rowsIn('photos')).toBe(0);
    expect(await rowsIn('photo_cleanup')).toBe(0);

    const added = await store({ sourceUrl: 'HTTPS://maps.example/sheets/4' });
    expect(added.ok && (await stored(added.id)).sourceUrl).toBe(SOURCE);
    // A script from before the source existed.
    const without = await store({});
    expect(without.ok && (await stored(without.id)).sourceUrl).toBeNull();
  });
});

describe('migration 0027 on a site with photos', () => {
  const idOf = (status: string) => String(PHOTO_STATUSES.indexOf(status as 'waiting')).repeat(32);
  const EMPTY = "description = '', caption = '', author = NULL, license = NULL, license_url = NULL";
  /** As the Worker from before the migration deletes a photo. */
  const deleteAsBefore = (id: string) =>
    env.DB.prepare(
      `UPDATE photos SET status = 'deleted', version = version + 1, ${EMPTY} WHERE id = ?`,
    )
      .bind(id)
      .run();
  const insertAsBefore = (id: string, status: string) =>
    env.DB.prepare(
      `INSERT INTO photos (id, uploader_id, description, caption, author, license, license_url,
         width, height, widths, type, bytes, status, created_at, published_at)
       VALUES (?1, 'system', IIF(?2 = 'deleted', '', 'A map'), '', IIF(?2 = 'deleted', NULL, 'Sam'),
         NULL, NULL, 10, 10, '[320]', 'image/png', 1, ?2, 'a', 'a')`,
    )
      .bind(id, status)
      .run();

  async function migrated() {
    await reset();
    await applyD1Migrations(
      env.DB,
      env.TEST_MIGRATIONS.filter((m) => m.name < '0027'),
    );
    for (const status of PHOTO_STATUSES) await insertAsBefore(idOf(status), status);
    const before = await photosNow();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    return before;
  }
  const photosNow = async () =>
    (await env.DB.prepare('SELECT * FROM photos ORDER BY id').all()).results;

  it('keeps every photo as it is, without a source', async () => {
    const before = await migrated();
    expect(before).toHaveLength(PHOTO_STATUSES.length);
    expect(await photosNow()).toEqual(before.map((photo) => ({ ...photo, source_url: null })));
  });

  it('lets the Worker from before add and delete photos, also one with a source', async () => {
    await migrated();
    await insertAsBefore('f'.repeat(32), 'published');
    await deleteAsBefore(idOf('waiting'));
    await correct(idOf('published'), { sourceUrl: SOURCE, license: 'Public domain' });
    expect(await row(idOf('published'))).toMatchObject({ source_url: SOURCE });
    await deleteAsBefore(idOf('published'));
    expect(await row(idOf('published'))).toMatchObject({ status: 'deleted', source_url: null });
  });

  it('never keeps a source with a deleted photo, whoever writes it', async () => {
    await migrated();
    const set = env.DB.prepare('UPDATE photos SET source_url = ? WHERE id = ?');
    await set.bind(SOURCE, idOf('deleted')).run();
    expect(await row(idOf('deleted'))).toMatchObject({ source_url: null });
    await expect(set.bind('', idOf('hidden')).run()).rejects.toThrow(/CHECK/);
    const copy = (status: string) =>
      env.DB.prepare(
        `INSERT INTO photos (id, uploader_id, description, caption, width, height, widths, type,
           bytes, status, created_at, published_at, source_url)
         VALUES (?, 'system', ?, '', 10, 10, '[320]', 'image/png', 1, ?, 'a', 'a', ?)`,
      ).bind('e'.repeat(32), status === 'deleted' ? '' : 'A map', status, SOURCE);
    await expect(copy('deleted').run()).rejects.toThrow(/a deleted photo has no source/);
    await copy('published').run();
  });
});

describe('a correction', () => {
  it('changes only what it gets, and leaves the pages to the queue', async () => {
    const photo = await uploaded(await signedIn(), { fields: MAP });
    const other = await uploaded(await signedIn('trusted', { id: 'u-other' }));
    await publish('in-text', `![My own words](${photoPath(photo.id)})`);
    await publish('no-words', `![](${photoPath(photo.id)})`);
    await publish('as-main', 'A page.', photo);
    await publish('elsewhere', photoLine(other));
    expect(await waitingKeys()).toEqual([]);
    const { version, ...before } = await stored(photo.id);

    const changes = { sourceUrl: SOURCE, author: 'Crane & Sons', description: 'A street map' };
    expect(await correct(photo.id, { ...changes, caption: MAP.caption })).toEqual({
      changed: ['description', 'author', 'sourceUrl'],
    });
    expect(await stored(photo.id)).toEqual({ ...before, ...changes, version: version + 1 });
    expect((await waitingKeys()).sort()).toEqual(
      ['as-main', 'in-text', `media/${photo.id}`, 'no-words'].map((slug) => `html/${slug}.html`),
    );
    // Nothing is rendered yet.
    expect(await storedPage('html/in-text.html')).toContain('By Crane Maps');

    expect(await renderQueued(photoDeps())).toBe(0);
    const [inText, noWords, asMain, own] = await Promise.all(
      ['in-text', 'no-words', 'as-main', `media/${photo.id}`].map((slug) =>
        storedPage(`html/${slug}.html`),
      ),
    );
    for (const page of [inText, noWords, asMain])
      expect(page).toMatch(/By Crane &(amp|#x26); Sons/);
    // The words in the text of a page belong to that page.
    expect(inText).toContain('alt="My own words"');
    expect(inText).not.toContain('A street map');
    expect(noWords).toContain('alt="A street map"');
    expect(asMain).toContain('alt="A street map"');
    expect(own).toContain(`href="${SOURCE}"`);
  });

  it('reaches the page of an area and the data for search engines', async () => {
    const photo = await uploaded(await signedIn(), { fields: MAP });
    const main = `main_photo: ${photoPath(photo.id)}`;
    for (const [slug, about] of [
      ['elm-park', 'title: Elm Park\ntype: place'],
      ['areas/old-town', 'title: Old Town\ntype: description'],
    ] as const) {
      const text = `---\n${about}\n${main}\n---\n\nWords.`;
      expect(await submitRevision(photoDeps(), revision(slug, text))).toMatchObject({ ok: true });
    }
    const licenseUrl = 'https://license.example/pd';
    await correct(photo.id, { license: 'Free for all', licenseUrl, caption: 'Sheet 5' });
    const keys = await waitingKeys();
    expect(keys).toHaveLength(3);
    expect(await renderQueued(photoDeps())).toBe(0);
    const [place, area, own] = await Promise.all(
      ['elm-park', 'areas/old-town', `media/${photo.id}`].map((slug) => {
        const key = keys.find((one) => one.startsWith(`html/${slug}`));
        return storedPage(key ?? 'no such page');
      }),
    );
    for (const page of [place, area]) expect(page).toContain('Sheet 5</span>');
    for (const page of [place, own]) {
      const data = /<script type="application\/ld\+json">(.*?)<\/script>/.exec(page ?? '')?.[1];
      expect(data).toContain(`"license":"${licenseUrl}"`);
      expect(data).toContain('"caption":"Sheet 5"');
    }
  });

  it('leaves none of its words after a deletion, in no table that keeps them', async () => {
    const photo = await uploaded(await signedIn(), { fields: MAP });
    await correct(photo.id, {
      description: 'Zebra one',
      caption: 'Zebra two',
      author: 'Zebra three',
      license: 'Zebra four',
      licenseUrl: 'https://zebra.example/five',
      sourceUrl: 'https://zebra.example/six',
    });
    await moderate(await stored(photo.id), 'delete');
    for (const table of ['photos', 'audit_log']) {
      const { results } = await env.DB.prepare(`SELECT * FROM ${table}`).all();
      expect(results.length).toBeGreaterThan(0);
      const words = JSON.stringify(results);
      for (const word of ['ebra', MAP.description, MAP.caption, MAP.author, MAP.license])
        expect(words).not.toContain(word);
    }
    expect((await corrections()).length).toBe(1);
  });

  it('gives up with its own error if the site never stops changing', async () => {
    const photo = await uploaded(await signedIn(), { fields: MAP });
    const deps = photoDeps();
    const write = vi.spyOn(deps.photos, 'correct').mockRejectedValue(new StalePlanError());
    await expect(correct(photo.id, { sourceUrl: SOURCE }, { deps })).rejects.toThrow(
      /Other changes kept coming in between/,
    );
    expect(write).toHaveBeenCalledTimes(20);
    write.mockRejectedValue(new Error('no database'));
    await expect(correct(photo.id, { sourceUrl: SOURCE }, { deps })).rejects.toThrow('no database');
  });

  it('is in the log with the names of the details, and without their text', async () => {
    const photo = await uploaded(await signedIn(), { fields: { ...MAP, sourceUrl: SOURCE } });
    const moderator = await signedIn('moderator', { name: 'Ann' });
    const changes = { caption: 'Sheet 5', sourceUrl: `${SOURCE}5` };
    await correct(photo.id, changes, { actorId: moderator.id });
    expect(await corrections()).toEqual([
      { actor_id: moderator.id, target: photo.id, detail: '{"fields":["caption","sourceUrl"]}' },
    ]);
    const page = await get(`/admin/photos/${photo.id}`, { visitor: moderator });
    expect(await page.text()).toContain(
      'Ann corrected the photo’s details: caption, web address of the original.',
    );
  });

  it('does nothing the second time', async () => {
    const photo = await uploaded(await signedIn(), { fields: MAP });
    const changes = { sourceUrl: 'https://maps.example/Straße', caption: ' Sheet\n5 ' };
    await correct(photo.id, changes);
    await renderQueued(photoDeps());
    const state = async () => [await row(photo.id), await corrections(), await siteVersion()];
    const before = await state();
    expect(await correct(photo.id, changes)).toEqual({ changed: [] });
    expect(await correct(photo.id, {})).toEqual({ changed: [] });
    expect(await state()).toEqual(before);
    expect(await waitingKeys()).toEqual([]);
  });

  it('queues nothing for a photo whose details nobody can read', async () => {
    const waiting = await uploaded(await signedIn('new'), { fields: MAP });
    const hidden = await uploaded(await signedIn(), { fields: MAP });
    await publish('elm-park', photoLine(hidden));
    await moderate(hidden, 'hide');
    for (const { id } of [waiting, hidden]) {
      expect(await correct(id, { sourceUrl: SOURCE })).toEqual({ changed: ['sourceUrl'] });
      expect((await stored(id)).sourceUrl).toBe(SOURCE);
    }
    expect(await waitingKeys()).toEqual([]);
    // They have it as soon as readers see the photo.
    await moderate(await stored(hidden.id), 'show');
    expect(await storedPage(`html/media/${hidden.id}.html`)).toContain(SOURCE);
  });

  it('has the rules of an upload', async () => {
    const photo = await uploaded(await signedIn(), { fields: MAP });
    const before = await row(photo.id);
    await expect(
      correct(photo.id, { caption: 'New', description: '', sourceUrl: 'data:text/html,x' }),
    ).rejects.toThrow(
      `The photo "${photo.id}" can’t be corrected like this:
- Describe the photo for people who can’t see it.
- Enter the full web address of the original, starting with https:// or http://.`,
    );
    expect(await row(photo.id)).toEqual(before);
    expect(await corrections()).toEqual([]);
  });

  it('needs a photo that exists and is not deleted', async () => {
    const photo = await uploaded(await signedIn(), { fields: MAP });
    await moderate(photo, 'delete');
    await expect(correct(photo.id, { sourceUrl: SOURCE })).rejects.toThrow(/is deleted/);
    await expect(correct('0'.repeat(32), { sourceUrl: SOURCE })).rejects.toThrow(/no photo/);
    expect(await corrections()).toEqual([]);
  });

  it('needs an active moderator or admin', async () => {
    const photo = await uploaded(await signedIn(), { fields: MAP });
    await signedIn('new');
    await signedIn('moderator', { id: 'u-suspended', status: 'suspended' });
    for (const actorId of ['u-new', 'u-trusted', 'u-suspended'])
      await expect(correct(photo.id, { sourceUrl: SOURCE }, { actorId })).rejects.toThrow(
        /can’t correct photos/,
      );
    await expect(correct(photo.id, { sourceUrl: SOURCE }, { actorId: 'nobody' })).rejects.toThrow(
      /no account "nobody"/,
    );
    expect((await stored(photo.id)).sourceUrl).toBeNull();
    await signedIn('admin');
    await correct(photo.id, { sourceUrl: SOURCE }, { actorId: 'u-admin' });
    expect((await stored(photo.id)).sourceUrl).toBe(SOURCE);
  });

  it('makes a form ask again that someone opened before', async () => {
    const uploader = await signedIn();
    const moderator = await signedIn('moderator');
    const photo = await uploaded(uploader, { fields: MAP });
    await correct(photo.id, { caption: 'Sheet 5' });

    const form = { version: String(photo.version), action: 'hide', reason: 'Not a map' };
    const decision = await postForm(`/admin/photos/${photo.id}`, form, { visitor: moderator });
    expect(decision.status).toBe(409);
    const shown = await decision.text();
    expect(shown).toContain('Someone else reviewed or changed this photo');
    expect(shown).toContain('Sheet 5');
    expect(shown).toContain('Not a map');
    expect(shown).toContain(`name="version" value="${photo.version + 1}"`);
    const own = `/account/photos/${photo.id}/delete`;
    const deletion = await postForm(own, { version: '1' }, { visitor: uploader });
    expect(deletion.status).toBe(409);
    expect((await stored(photo.id)).status).toBe('published');
  });
});

describe('a correction at the same moment as another change', () => {
  /** Runs `change` right before the first correction writes. */
  async function during(
    id: string,
    changes: Partial<PhotoDetails>,
    change: () => Promise<unknown>,
  ) {
    const deps = photoDeps();
    const stop = pauseBefore(deps.photos, 'correct');
    const work = correct(id, changes, { deps, actorId: 'u-moderator' });
    await stop.reachedBy(work);
    await change();
    stop.resume();
    return work;
  }
  async function mapWithModerator() {
    await signedIn('moderator');
    return uploaded(await signedIn(), { fields: MAP });
  }

  it('keeps both corrections', async () => {
    const { id, version } = await mapWithModerator();
    const work = during(id, { sourceUrl: SOURCE }, () => correct(id, { caption: 'Sheet 5' }));
    expect(await work).toEqual({ changed: ['sourceUrl'] });
    expect(await stored(id)).toMatchObject({
      sourceUrl: SOURCE,
      caption: 'Sheet 5',
      version: version + 2,
    });
    expect(await corrections()).toHaveLength(2);
  });

  it('writes nothing for the same correction twice', async () => {
    const { id, version } = await mapWithModerator();
    const work = during(id, { sourceUrl: SOURCE }, () => correct(id, { sourceUrl: SOURCE }));
    expect(await work).toEqual({ changed: [] });
    expect((await stored(id)).version).toBe(version + 1);
    expect(await corrections()).toHaveLength(1);
  });

  it('checks the rules again with the details of the other one', async () => {
    const { id } = await mapWithModerator();
    const work = during(id, { sourceUrl: SOURCE }, () => correct(id, { author: null }));
    await expect(work).rejects.toThrow(/Only a photo by someone else/);
    expect(await stored(id)).toMatchObject({ author: null, sourceUrl: null });
  });

  it('never gives words back to a photo that was deleted, waiting or public', async () => {
    const { id } = await mapWithModerator();
    const waiting = await uploaded(await signedIn('new'), { fields: MAP });
    for (const photo of [await stored(id), waiting]) {
      const work = during(photo.id, { sourceUrl: SOURCE }, () => moderate(photo, 'delete'));
      await expect(work).rejects.toThrow(/is deleted/);
      expect(await row(photo.id)).toMatchObject({
        source_url: null,
        description: '',
        author: null,
      });
    }
    expect(await corrections()).toEqual([]);
  });

  it('knows the page that starts to use the photo', async () => {
    const photo = await mapWithModerator();
    await during(photo.id, { sourceUrl: SOURCE }, () => publish('elm-park', photoLine(photo)));
    expect((await waitingKeys()).sort()).toEqual([
      'html/elm-park.html',
      `html/media/${photo.id}.html`,
    ]);
  });

  it('stays through a hide, and through a hide and a show', async () => {
    const { id } = await mapWithModerator();
    await publish('elm-park', photoLine(await stored(id)));
    const step = async (action: string) => moderate(await stored(id), action);
    await during(id, { sourceUrl: SOURCE }, () => step('hide'));
    expect(await stored(id)).toMatchObject({ status: 'hidden', sourceUrl: SOURCE });
    // Readers see nothing of the photo now, so nothing has to be rendered.
    expect(await waitingKeys()).toEqual([]);
    await step('show');
    await during(id, { caption: 'Sheet 5' }, async () => {
      await step('hide');
      await step('show');
    });
    expect(await stored(id)).toMatchObject({
      status: 'published',
      sourceUrl: SOURCE,
      caption: 'Sheet 5',
    });
    expect((await waitingKeys()).sort()).toEqual(['html/elm-park.html', `html/media/${id}.html`]);
  });

  it('knows that the photo went public', async () => {
    await signedIn('moderator');
    const photo = await uploaded(await signedIn('new'), { fields: MAP });
    await during(photo.id, { sourceUrl: SOURCE }, () => moderate(photo, 'approve'));
    expect(await waitingKeys()).toEqual([`html/media/${photo.id}.html`]);
  });

  it('is refused if the account loses its role', async () => {
    const { id } = await mapWithModerator();
    const work = during(id, { sourceUrl: SOURCE }, () =>
      env.DB.prepare("UPDATE users SET trust_level = 'trusted' WHERE id = 'u-moderator'").run(),
    );
    await expect(work).rejects.toThrow(/can’t correct photos/);
    expect((await stored(id)).sourceUrl).toBeNull();
  });
});
