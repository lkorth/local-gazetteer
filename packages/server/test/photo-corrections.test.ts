import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import type { Photo, PhotoStatus, TrustLevel } from '@local-gazetteer/core';
import { RATE_LIMITS, TRUST_LEVELS, photoLine, photoPath } from '@local-gazetteer/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { D1PhotoRepository, changePhoto, correctPhoto, submitRevision } from '../src/index.js';
import { D1AccountRepository } from '../src/accounts.js';
import { D1RateLimiter } from '../src/rate-limiter.js';
import { D1RenderQueue } from '../src/render-queue.js';
import { revision, source } from './helpers.js';
import type { Visitor } from './http.js';
import { get, postForm, signedIn } from './http.js';
import { FIELDS, photoDeps, photos, uploaded } from './photo-helpers.js';

// People correct the details of a photo on the site, and new accounts wait for a review
// (decision 0024).

afterEach(() => vi.restoreAllMocks());

const SOURCE = 'https://maps.example/sheets/4';
/** What the browser sends for the photo of `FIELDS` if nobody changed anything. */
const FORM = {
  description: 'A park with old elms',
  caption: 'Early spring',
  maker: 'own',
  author: '',
  license: '',
  sourceUrl: '',
};
const BY_OTHER = { maker: 'other', author: 'Zebra Maps', license: 'Zebra said yes' };

let newbie: Visitor;
let trusted: Visitor;
let moderator: Visitor;
let admin: Visitor;
beforeEach(async () => {
  newbie = await signedIn('new', { id: 'u-newbie', name: 'Nell' });
  trusted = await signedIn('trusted', { id: 'u-trusted', name: 'Tom' });
  moderator = await signedIn('moderator', { id: 'u-moderator', name: 'Ann' });
  admin = await signedIn('admin', { id: 'u-admin', name: 'Ada' });
});

async function stored(id: string): Promise<Photo> {
  const photo = await photos().find(id);
  if (!photo) throw new Error(`There is no photo ${id}`);
  return photo;
}

const moderate = async (id: string, action: 'approve' | 'reject' | 'hide' | 'show' | 'delete') =>
  changePhoto(photoDeps(), await stored(id), action, {
    actorId: admin.id,
    reason: 'A reason',
    region: null,
  });

/** A photo that everyone sees. */
async function published(uploader: Visitor, fields = {}): Promise<Photo> {
  const photo = await uploaded(uploader, { fields: { ...FIELDS, ...fields } });
  if (photo.status === 'waiting') await moderate(photo.id, 'approve');
  return stored(photo.id);
}

const correct = async (visitor: Visitor | null, id: string, form: Record<string, string> = {}) =>
  postForm(
    `/account/photos/${id}/correct`,
    { version: String((await stored(id)).version), ...FORM, ...form },
    { visitor },
  );

const setLevel = (id: string, level: TrustLevel) =>
  env.DB.prepare('UPDATE users SET trust_level = ? WHERE id = ?').bind(level, id).run();
const setStatus = (id: string, status: 'active' | 'suspended') =>
  env.DB.prepare('UPDATE users SET status = ? WHERE id = ?').bind(status, id).run();

const withdraw = async (visitor: Visitor, id: string) =>
  postForm(
    `/account/photos/${id}/withdraw`,
    { correction: (await waiting(id))?.id ?? '' },
    { visitor },
  );

const waiting = (id: string) => photos().waitingCorrection(id);

/** Sends a correction by the new account, which waits. */
async function proposed(photo: Photo, form: Record<string, string> = { caption: 'Zebra' }) {
  expect((await correct(newbie, photo.id, form)).status).toBe(303);
  const correction = await waiting(photo.id);
  if (!correction) throw new Error('Nothing waits');
  return correction;
}

async function review(
  visitor: Visitor | null,
  id: string,
  action: string,
  form: Record<string, string> = {},
) {
  return postForm(
    `/admin/photos/${id}/correction`,
    {
      version: String((await stored(id)).version),
      correction: (await waiting(id))?.id ?? '',
      action,
      reason: '',
      ...form,
    },
    { visitor },
  );
}

const log = async () =>
  (
    await env.DB.prepare(
      `SELECT actor_id, action, detail FROM audit_log WHERE action LIKE 'photo.%correct%'
       ORDER BY rowid`,
    ).all<{ actor_id: string; action: string; detail: string }>()
  ).results.map(({ actor_id, action, detail }) => [
    actor_id,
    action,
    JSON.parse(detail) as unknown,
  ]);

/** Everything in the tables that could have the words of a correction. */
async function allWords(): Promise<string> {
  const tables = ['photos', 'photo_corrections', 'audit_log', 'render_queue', 'rate_limits'];
  const rows = await env.DB.batch(tables.map((t) => env.DB.prepare(`SELECT * FROM ${t}`)));
  return JSON.stringify(rows.map(({ results }) => results));
}

const page = async (path: string, visitor: Visitor | null) => (await get(path, { visitor })).text();

/** Does something else right before the transaction of the first call of `method`. */
function during(method: 'correct' | 'propose' | 'dropCorrection', act: () => Promise<unknown>) {
  const original = D1PhotoRepository.prototype[method] as (...args: unknown[]) => Promise<never>;
  vi.spyOn(D1PhotoRepository.prototype, method).mockImplementationOnce(async function (
    this: D1PhotoRepository,
    ...args: unknown[]
  ) {
    await act();
    return original.apply(this, args);
  });
}

describe('the form for a correction', () => {
  it('is for the uploader and for moderators, in the states that they can correct', async () => {
    const photo = await published(newbie);
    const path = `/account/photos/${photo.id}/correct`;
    const statuses = async () =>
      Promise.all(
        [newbie, trusted, moderator, admin].map(
          async (visitor) => (await get(path, { visitor })).status,
        ),
      );
    expect(await statuses()).toEqual([200, 403, 200, 200]);
    // Reading and sending have the same rule.
    expect((await correct(trusted, photo.id, { caption: 'x' })).status).toBe(403);
    await moderate(photo.id, 'hide');
    expect(await statuses()).toEqual([403, 404, 200, 200]);
    expect((await correct(newbie, photo.id, { caption: 'x' })).status).toBe(403);
    expect((await correct(moderator, photo.id, { caption: 'x' })).status).toBe(303);
    expect(await stored(photo.id)).toMatchObject({ caption: 'x', status: 'hidden' });
    await moderate(photo.id, 'delete');
    expect(await statuses()).toEqual([303, 404, 404, 404]);
    for (const visitor of [newbie, moderator, admin])
      expect((await correct(visitor, photo.id, { caption: 'Zebra' })).status).toBe(403);
    expect(await allWords()).not.toContain('Zebra');

    const rejected = await uploaded(newbie);
    await moderate(rejected.id, 'reject');
    expect((await correct(newbie, rejected.id, { caption: 'x' })).status).toBe(403);
    expect((await correct(moderator, rejected.id, { caption: 'x' })).status).toBe(303);
  });

  it('leads someone who is signed out to sign in and back, and keeps what they sent', async () => {
    const { id } = await published(trusted);
    const path = `/account/photos/${id}/correct`;
    const asked = await get(path);
    expect(asked.status).toBe(303);
    expect(asked.headers.get('location')).toBe(`/login?next=${encodeURIComponent(path)}`);
    const sent = await correct(null, id, { caption: 'My <words>' });
    expect(sent.status).toBe(401);
    expect(await sent.text()).toContain('name="caption" value="My &lt;words&gt;"');
    expect((await get('/account/photos/nope/correct', { visitor: admin })).status).toBe(404);
    expect((await stored(id)).caption).toBe(FORM.caption);
  });

  it('is filled in, and comes back with the text after a problem or a new session', async () => {
    const { id } = await published(trusted, { ...BY_OTHER, sourceUrl: SOURCE });
    const html = await page(`/account/photos/${id}/correct`, trusted);
    for (const text of [FORM.caption, BY_OTHER.author, BY_OTHER.license, SOURCE])
      expect(html).toContain(`value="${text}"`);
    const form = { ...BY_OTHER, description: 'My words', sourceUrl: 'maps' };
    const wrong = await correct(trusted, id, form);
    expect(wrong.status).toBe(422);
    const again = await wrong.text();
    expect(again).toContain('Enter the full web address of the original');
    expect(again).toContain('My words</textarea>');
    expect(again).toContain('value="maps"');
    const stale = await correct(trusted, id, { ...form, csrf: 'old' });
    expect(stale.status).toBe(403);
    expect(await stale.text()).toContain('My words</textarea>');
    expect((await stored(id)).version).toBe(1);
  });

  it('is linked from the pages of the photo', async () => {
    const photo = await published(trusted);
    const link = `href="/account/photos/${photo.id}/correct"`;
    expect(await page(photoPath(photo.id), null)).toContain(link);
    expect(await page(`/account/photos/${photo.id}`, trusted)).toContain(link);
    expect(await page(`/admin/photos/${photo.id}`, moderator)).toContain(link);
    await moderate(photo.id, 'hide');
    expect(await page(`/account/photos/${photo.id}`, trusted)).not.toContain(link);
    expect(await page(`/admin/photos/${photo.id}`, moderator)).toContain(link);
  });
});

describe('a correction that applies at once', () => {
  it('changes the photo and its pages, for a trusted uploader and for moderators', async () => {
    const photo = await published(trusted);
    const text = source({ title: 'Oak', type: 'topic' }, photoLine(photo));
    expect(await submitRevision(photoDeps(), revision('oak', text))).toMatchObject({ ok: true });
    const response = await correct(trusted, photo.id, { ...BY_OTHER, sourceUrl: SOURCE });
    expect(response.headers.get('location')).toBe(`/account/photos/${photo.id}`);
    expect(await stored(photo.id)).toMatchObject({
      author: 'Zebra Maps',
      licenseUrl: null,
      sourceUrl: SOURCE,
      version: photo.version + 1,
    });
    for (const path of ['/oak', photoPath(photo.id)])
      expect(await page(path, null)).toContain('By Zebra Maps');

    const next = await correct(moderator, photo.id, { ...BY_OTHER, maker: '', author: 'Crane' });
    expect(next.headers.get('location')).toBe(`/admin/photos/${photo.id}`);
    expect(await page('/oak', null)).toContain('By Crane');
    expect(await log()).toEqual([
      [trusted.id, 'photo.correct', { fields: ['author', 'license', 'licenseUrl', 'sourceUrl'] }],
      [moderator.id, 'photo.correct', { fields: ['author', 'sourceUrl'] }],
    ]);
    expect(await page('/admin/review', moderator)).toContain('Nothing is waiting for review.');
  });

  it('does nothing if the form changes nothing, or arrives twice', async () => {
    const photo = await published(trusted);
    expect((await correct(trusted, photo.id)).status).toBe(303);
    expect((await stored(photo.id)).version).toBe(photo.version);
    const form = { version: String(photo.version), caption: 'Summer' };
    for (let i = 0; i < 2; i++) expect((await correct(trusted, photo.id, form)).status).toBe(303);
    expect((await stored(photo.id)).version).toBe(photo.version + 1);
    expect(await log()).toHaveLength(1);
  });

  it('lets only the uploader say that they made it', async () => {
    const photo = await published(trusted, BY_OTHER);
    const refused = await correct(moderator, photo.id, { maker: 'own' });
    expect(refused.status).toBe(422);
    expect(await refused.text()).toContain('Only the person who uploaded the photo can say');
    expect((await stored(photo.id)).author).toBe('Zebra Maps');
    expect((await correct(trusted, photo.id, { maker: 'own' })).status).toBe(303);
    expect((await stored(photo.id)).author).toBeNull();
    // Then a moderator can still say that someone else did, with the license.
    const noLicense = await correct(moderator, photo.id, { ...BY_OTHER, license: '' });
    expect(noLicense.status).toBe(422);
    expect((await correct(moderator, photo.id, BY_OTHER)).status).toBe(303);
    expect((await stored(photo.id)).author).toBe('Zebra Maps');
  });

  it('applies to the photo of a new account that waits, and an open review asks again', async () => {
    const photo = await uploaded(newbie);
    expect((await correct(newbie, photo.id, { caption: 'Summer' })).status).toBe(303);
    expect(await waiting(photo.id)).toBeNull();
    expect(await stored(photo.id)).toMatchObject({ caption: 'Summer', status: 'waiting' });
    const form = { version: String(photo.version), action: 'approve' };
    const old = await postForm(`/admin/photos/${photo.id}`, form, { visitor: trusted });
    expect(old.status).toBe(409);
    expect((await stored(photo.id)).status).toBe('waiting');
  });

  it('shows what is different if the photo changed since the form was opened', async () => {
    const photo = await published(trusted);
    await correct(moderator, photo.id, { caption: 'Late spring' });
    const form = { version: String(photo.version), description: 'Two elms' };
    const response = await correct(trusted, photo.id, form);
    expect(response.status).toBe(409);
    const html = await response.text();
    expect(html).toContain('Two elms</textarea>');
    expect(html).toContain('Now: Late spring</dd>');
    expect(html).toContain(`New: ${FORM.caption}</dd>`);
    expect(html).toContain(`name="version" value="${photo.version + 1}"`);
    expect(await stored(photo.id)).toMatchObject({
      caption: 'Late spring',
      description: FORM.description,
    });
  });
});

describe('the form of a moderator for an own photo that someone else made by now', () => {
  it('has the maker of the photo now, and the words of the moderator', async () => {
    const photo = await published(trusted);
    await correct(trusted, photo.id, { ...BY_OTHER, sourceUrl: SOURCE });
    const form = { version: String(photo.version), caption: 'Late spring' };
    // An old session makes no difference: the page shows what changed.
    for (const session of [{}, { csrf: 'old' }] as Record<string, string>[]) {
      const response = await correct(moderator, photo.id, { ...form, ...session });
      expect(response.status).toBe(409);
      const html = await response.text();
      expect(html).not.toContain('Only the person who uploaded the photo can say');
      for (const text of [BY_OTHER.author, BY_OTHER.license, SOURCE, 'Late spring'])
        expect(html).toContain(`value="${text}"`);
      expect(html).toContain(`Now: ${FORM.caption}</dd>`);
      expect(html).toContain('New: Late spring</dd>');
      expect(html).not.toContain('<dt>Made by</dt>');
    }
    expect((await stored(photo.id)).caption).toBe(FORM.caption);
  });
});

describe('a correction by a new account', () => {
  it('waits while everyone sees the old details, and then shows after the approval', async () => {
    const photo = await published(newbie);
    const { changes } = await proposed(photo, { ...FORM, ...BY_OTHER, sourceUrl: SOURCE });
    expect(changes).toMatchObject({ author: 'Zebra Maps', licenseUrl: null, sourceUrl: SOURCE });
    expect(await stored(photo.id)).toEqual(photo);
    expect(await page(photoPath(photo.id), null)).not.toContain('Zebra');
    const own = await page(`/account/photos/${photo.id}`, newbie);
    expect(own).toContain('Your correction is waiting for review');
    expect(own).toContain('New: Zebra Maps</dd>');

    const queue = await page('/admin/review', trusted);
    expect(queue).toContain('Zebra Maps');
    expect(queue).toContain('View the original on maps.example');
    expect(queue).toContain('Review queue (1<');
    expect(await page('/admin', trusted)).toContain('Review queue (1<');
    expect(await page(`/admin/photos/${photo.id}/correction`, trusted)).toContain('Zebra Maps');

    const approved = await review(trusted, photo.id, 'approve');
    expect(approved.headers.get('location')).toBe('/admin/review');
    expect(await stored(photo.id)).toMatchObject({ author: 'Zebra Maps', sourceUrl: SOURCE });
    expect(await page(photoPath(photo.id), null)).toContain('By Zebra Maps');
    expect(await waiting(photo.id)).toBeNull();
    expect(await page('/admin/review', trusted)).toContain('Nothing is waiting for review.');
    const [sent, decided] = await log();
    expect(sent).toMatchObject([
      newbie.id,
      'photo.propose-correction',
      { fields: expect.arrayContaining(['author']) as unknown },
    ]);
    expect(decided).toMatchObject([
      trusted.id,
      'photo.approve-correction',
      { proposedBy: newbie.id },
    ]);
    const moderated = await page(`/admin/photos/${photo.id}`, moderator);
    expect(moderated).toContain('Nell sent a correction for review: maker');
    expect(moderated).toContain('Tom approved a correction by Nell: maker');
  });

  it('is replaced by a newer one, which starts from it', async () => {
    const photo = await published(newbie);
    const first = await proposed(photo);
    const form = await page(`/account/photos/${photo.id}/correct`, newbie);
    expect(form).toContain('value="Zebra"');
    // The same form again changes nothing, so an open review still fits.
    expect(await proposed(photo)).toEqual(first);
    const second = await proposed(photo, { caption: 'Zebra', description: 'Two elms' });
    expect(second.id).not.toBe(first.id);
    expect(second.changes).toEqual({ caption: 'Zebra', description: 'Two elms' });
    const nothing = await correct(newbie, photo.id);
    expect(nothing.status).toBe(422);
    expect(await nothing.text()).toContain('withdraw it on the page of your photo');
    expect(await waiting(photo.id)).toEqual(second);
    // Someone who is trusted by now needs no review, and the old correction goes.
    await env.DB.prepare("UPDATE users SET trust_level = 'trusted' WHERE id = ?")
      .bind(newbie.id)
      .run();
    expect((await correct(newbie, photo.id, { caption: 'Autumn' })).status).toBe(303);
    expect((await stored(photo.id)).caption).toBe('Autumn');
    expect(await waiting(photo.id)).toBeNull();
  });

  it('applies if its author is trusted by now and sends the same form', async () => {
    const photo = await published(newbie);
    await proposed(photo);
    await setLevel(newbie.id, 'trusted');
    expect(await page(`/account/photos/${photo.id}/correct`, newbie)).toContain(
      '>Save these details</button>',
    );
    expect((await correct(newbie, photo.id, { caption: 'Zebra' })).status).toBe(303);
    expect((await stored(photo.id)).caption).toBe('Zebra');
    expect(await waiting(photo.id)).toBeNull();
  });

  it('goes with its words if someone rejects it, and the uploader sees the reason', async () => {
    const photo = await published(newbie);
    await proposed(photo);
    const long = await review(trusted, photo.id, 'reject', { reason: 'x'.repeat(501) });
    expect(long.status).toBe(422);
    expect(await long.text()).toContain('x'.repeat(501));
    const reason = 'It was <autumn>';
    expect((await review(trusted, photo.id, 'reject', { reason })).status).toBe(303);
    expect(await allWords()).not.toContain('Zebra');
    expect(await stored(photo.id)).toEqual(photo);
    const own = await page(`/account/photos/${photo.id}`, newbie);
    expect(own).toContain('Your last correction was rejected');
    expect(own).toContain('It was &lt;autumn&gt;');
    expect((await log()).at(-1)).toEqual([
      trusted.id,
      'photo.reject-correction',
      { fields: ['caption'], reason, proposedBy: newbie.id },
    ]);
    // What a moderator does in between doesn't hide the reason, but the next correction does.
    await correct(moderator, photo.id, { caption: 'Autumn' });
    expect(await page(`/account/photos/${photo.id}`, newbie)).toContain('was rejected');
    await proposed(photo);
    expect(await page(`/account/photos/${photo.id}`, newbie)).not.toContain('was rejected');
  });

  it('can be withdrawn by the uploader, and only by them', async () => {
    const photo = await published(newbie);
    const old = await proposed(photo);
    const { id } = await proposed(photo, { caption: 'Zebra two' });
    const withdraw = (visitor: Visitor | null, correction: string, form = {}) =>
      postForm(`/account/photos/${photo.id}/withdraw`, { correction, ...form }, { visitor });
    expect((await withdraw(null, id)).status).toBe(401);
    for (const visitor of [trusted, admin]) expect((await withdraw(visitor, id)).status).toBe(404);
    expect((await withdraw(newbie, id, { csrf: 'old' })).status).toBe(403);
    const newer = await withdraw(newbie, old.id);
    expect(newer.status).toBe(409);
    expect(await newer.text()).toContain('Zebra two');
    expect((await waiting(photo.id))?.id).toBe(id);
    for (let i = 0; i < 2; i++) expect((await withdraw(newbie, id)).status).toBe(303);
    expect(await allWords()).not.toContain('Zebra');
    expect((await log()).at(-1)).toEqual([
      newbie.id,
      'photo.withdraw-correction',
      { fields: ['caption'] },
    ]);
    expect((await get(`/account/photos/${photo.id}/withdraw`)).status).toBe(303);
  });

  it('is reviewed by everyone who reviews photos, but never by its author', async () => {
    const photo = await published(newbie);
    const path = `/admin/photos/${photo.id}/correction`;
    await proposed(photo);
    expect((await get(path)).status).toBe(303);
    expect((await get(path, { visitor: newbie })).status).toBe(403);
    expect((await review(newbie, photo.id, 'approve')).status).toBe(403);
    const signedOut = await review(null, photo.id, 'reject', { reason: 'My reason' });
    expect(signedOut.status).toBe(401);
    expect(await signedOut.text()).toContain('value="My reason"');
    expect((await review(trusted, photo.id, 'approve', { csrf: 'old' })).status).toBe(403);
    expect((await review(trusted, photo.id, 'publish')).status).toBe(404);
    for (const level of TRUST_LEVELS) {
      await env.DB.prepare('UPDATE users SET trust_level = ? WHERE id = ?')
        .bind(level, newbie.id)
        .run();
      expect((await review(newbie, photo.id, 'approve')).status).toBe(level === 'new' ? 403 : 409);
      if (level === 'new') continue;
      expect((await get(path, { visitor: newbie })).status).toBe(303);
      expect(await page('/admin/review', newbie)).toContain('Nothing is waiting for review.');
      // The transaction decides it too.
      const outcome = await photos().dropCorrection(
        photo.id,
        { id: (await waiting(photo.id))?.id ?? '', fields: [] },
        'reject-correction',
        { actorId: newbie.id, reason: '', region: null, now: new Date(), newId: () => level },
      );
      expect(outcome.status).toBe('refused');
    }
    for (const [i, visitor] of [trusted, moderator, admin].entries()) {
      await env.DB.prepare("UPDATE users SET trust_level = 'new' WHERE id = ?")
        .bind(newbie.id)
        .run();
      const caption = `Zebra ${i}`;
      await proposed(photo, { caption });
      expect((await review(visitor, photo.id, 'approve')).status).toBe(303);
      expect((await stored(photo.id)).caption).toBe(caption);
    }
  });

  it('waits outside the queue while the photo is hidden, and goes with a deletion', async () => {
    const photo = await published(newbie);
    await proposed(photo);
    await moderate(photo.id, 'hide');
    expect(await photos().countWaitingCorrections(admin.id)).toBe(0);
    expect((await review(admin, photo.id, 'approve')).status).toBe(409);
    expect(await page(`/account/photos/${photo.id}`, newbie)).toContain('Nobody can approve it');
    await moderate(photo.id, 'show');
    expect(await photos().countWaitingCorrections(admin.id)).toBe(1);
    const form = { version: String((await stored(photo.id)).version) };
    await postForm(`/account/photos/${photo.id}/delete`, form, { visitor: newbie });
    expect((await stored(photo.id)).status).toBe('deleted');
    expect(await allWords()).not.toContain('Zebra');
    expect(await page(`/account/photos/${photo.id}`, newbie)).not.toContain('correction');
  });

  it('can be withdrawn while the photo is hidden', async () => {
    const photo = await published(newbie);
    await proposed(photo);
    await moderate(photo.id, 'hide');
    expect((await withdraw(newbie, photo.id)).status).toBe(303);
    expect(await allWords()).not.toContain('Zebra');
    await moderate(photo.id, 'show');
    expect(await photos().countWaitingCorrections(admin.id)).toBe(0);
  });

  it('says nothing about a photo without a correction to review', async () => {
    const hidden = await published(newbie);
    await proposed(hidden);
    await moderate(hidden.id, 'hide');
    const rejected = await uploaded(newbie);
    await moderate(rejected.id, 'reject');
    const inUse = [await uploaded(newbie), await published(newbie)];
    const ids = [...inUse, hidden, rejected].map(({ id }) => id);
    for (const visitor of [trusted, moderator]) {
      for (const id of [...ids, 'f'.repeat(32)]) {
        const response = await get(`/admin/photos/${id}/correction`, { visitor });
        expect([response.status, response.headers.get('location')]).toEqual([303, '/admin/review']);
      }
      expect((await get('/admin/photos/nope/correction', { visitor })).status).toBe(404);
    }
  });

  it('is read together with its photo, so the queue never has a hidden one', async () => {
    let reads = 0;
    const counted = new D1PhotoRepository({
      prepare: (sql: string) => {
        reads++;
        return env.DB.prepare(sql);
      },
    } as unknown as D1Database);
    expect(await counted.waitingCorrections(10, admin.id)).toEqual([]);
    const photo = await published(newbie);
    const correction = await proposed(photo);
    expect(await counted.waitingCorrections(10, admin.id)).toEqual([{ photo, correction }]);
    expect(reads).toBe(2);
  });

  it('can be approved after a moderator made the same change', async () => {
    const photo = await published(newbie);
    await proposed(photo);
    await correct(moderator, photo.id, { caption: 'Zebra' });
    expect(await page('/admin/review', trusted)).toContain('The photo says all of this already.');
    expect((await review(trusted, photo.id, 'approve')).status).toBe(303);
    expect((await stored(photo.id)).caption).toBe('Zebra');
    expect(await waiting(photo.id)).toBeNull();
  });

  it('keeps the address of a license from a script until the license changes', async () => {
    const photo = await published(newbie, BY_OTHER);
    const licenseUrl = 'https://license.example/zebra';
    await correctPhoto(env.DB, photoDeps(), {
      id: photo.id,
      changes: { licenseUrl },
      actorId: 'system',
    });
    const { changes } = await proposed(photo, { ...BY_OTHER, caption: 'Zebra' });
    expect(changes).toEqual({ caption: 'Zebra' });
    expect((await review(trusted, photo.id, 'approve')).status).toBe(303);
    expect(await stored(photo.id)).toMatchObject({ caption: 'Zebra', licenseUrl });

    await proposed(photo, { ...BY_OTHER, caption: 'Zebra', license: 'Public domain' });
    const html = await page(`/admin/photos/${photo.id}/correction`, trusted);
    expect(html).toContain('<dt>Web address of the license</dt>');
    expect(html).toContain('View the license on license.example');
    expect((await review(trusted, photo.id, 'approve')).status).toBe(303);
    expect(await stored(photo.id)).toMatchObject({ license: 'Public domain', licenseUrl: null });
  });

  it('goes back to the reviewer if the photo changed, and keeps what a moderator corrected', async () => {
    const photo = await published(newbie);
    await proposed(photo);
    const { version } = await stored(photo.id);
    await correct(moderator, photo.id, { caption: 'Autumn', description: 'Two elms' });
    const old = await review(trusted, photo.id, 'approve', { version: String(version) });
    expect(old.status).toBe(409);
    const html = await old.text();
    expect(html).toContain('Now: Autumn</dd>');
    expect(html).toContain('New: Zebra</dd>');
    expect((await stored(photo.id)).caption).toBe('Autumn');
    expect((await review(trusted, photo.id, 'approve')).status).toBe(303);
    expect(await stored(photo.id)).toMatchObject({ caption: 'Zebra', description: 'Two elms' });
  });

  it('cannot be approved if it no longer fits the photo', async () => {
    const photo = await published(newbie, BY_OTHER);
    await proposed(photo, { ...BY_OTHER, sourceUrl: SOURCE });
    const own = { author: null, license: null, licenseUrl: null };
    await correctPhoto(env.DB, photoDeps(), { id: photo.id, changes: own, actorId: 'system' });
    expect(await page('/admin/review', trusted)).toContain('no longer fit together');
    expect(await page(`/account/photos/${photo.id}`, newbie)).toContain('no longer fit together');
    const form = await page(`/account/photos/${photo.id}/correct`, newbie);
    expect(form).toContain('no longer fit together');
    expect(form).not.toContain('filled in below');
    expect(form).toContain('value="own" required checked');
    expect((await review(trusted, photo.id, 'approve')).status).toBe(409);
    expect((await stored(photo.id)).sourceUrl).toBeNull();
    expect((await review(trusted, photo.id, 'reject')).status).toBe(303);
  });
});

describe('two people at the same moment', () => {
  it('never approves a newer correction than the reviewer saw', async () => {
    const photo = await published(newbie);
    await proposed(photo);
    during('correct', () => proposed(photo, { caption: 'Zebra two' }));
    const response = await review(trusted, photo.id, 'approve');
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('Zebra two');
    expect(await stored(photo.id)).toEqual(photo);
    expect((await waiting(photo.id))?.changes).toEqual({ caption: 'Zebra two' });
  });

  it('never rejects a newer correction than the reviewer saw, and keeps the reason', async () => {
    const photo = await published(newbie);
    await proposed(photo);
    during('dropCorrection', () => proposed(photo, { caption: 'Zebra two' }));
    const response = await review(trusted, photo.id, 'reject', { reason: 'It was autumn' });
    expect(response.status).toBe(409);
    const html = await response.text();
    expect(html).toContain('It was autumn</textarea>');
    expect(html).toContain('Zebra two');
    expect((await waiting(photo.id))?.changes).toEqual({ caption: 'Zebra two' });
  });

  it('never overwrites what a moderator corrects during the approval', async () => {
    const photo = await published(newbie);
    await proposed(photo);
    during('correct', () =>
      correctPhoto(env.DB, photoDeps(), {
        id: photo.id,
        changes: { caption: 'Autumn' },
        actorId: moderator.id,
      }),
    );
    const response = await review(trusted, photo.id, 'approve');
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('Now: Autumn</dd>');
    expect((await stored(photo.id)).caption).toBe('Autumn');
  });

  it('gives a deleted photo no words back, whatever is on its way', async () => {
    for (const act of ['approve', 'reject', 'propose', 'correct'] as const) {
      const photo = await published(newbie);
      if (act !== 'propose') await proposed(photo);
      const method =
        act === 'approve' || act === 'correct'
          ? 'correct'
          : act === 'reject'
            ? 'dropCorrection'
            : 'propose';
      during(method, () => moderate(photo.id, 'delete'));
      const response =
        act === 'approve' || act === 'reject'
          ? await review(trusted, photo.id, act)
          : await correct(act === 'propose' ? newbie : moderator, photo.id, { caption: 'Zebra' });
      expect(response.status, act).toBe(act === 'approve' || act === 'reject' ? 409 : 403);
      expect(await stored(photo.id)).toMatchObject({ status: 'deleted', caption: '' });
      expect(await waiting(photo.id)).toBeNull();
      vi.restoreAllMocks();
    }
    expect(await allWords()).not.toContain('Zebra');
  });

  it('asks again if the photo is approved while its uploader corrects it', async () => {
    const photo = await uploaded(newbie);
    during('correct', () => moderate(photo.id, 'approve'));
    const response = await correct(newbie, photo.id, { caption: 'Zebra' });
    expect(response.status).toBe(409);
    const html = await response.text();
    expect(html).toContain('value="Zebra"');
    expect(html).toContain('>Send this correction for review</button>');
    expect(await stored(photo.id)).toMatchObject({ status: 'published', caption: FORM.caption });
  });

  it('keeps the text of someone whose role an admin changes', async () => {
    const photo = await published(trusted);
    // Someone who needs a review by now gets one.
    during('correct', () => setLevel(trusted.id, 'new'));
    expect((await correct(trusted, photo.id, { caption: 'Zebra' })).status).toBe(303);
    expect((await stored(photo.id)).caption).toBe(FORM.caption);
    expect((await waiting(photo.id))?.changes).toEqual({ caption: 'Zebra' });
    vi.restoreAllMocks();
    during('correct', () => setLevel(moderator.id, 'trusted'));
    const refused = await correct(moderator, photo.id, { caption: 'Mine' });
    expect(refused.status).toBe(403);
    const kept = await refused.text();
    expect(kept).toContain('Copy it if you want to keep it.');
    expect(kept).toContain('Caption: Mine');
    expect(kept).not.toContain('Send the form again');
    vi.restoreAllMocks();
    during('dropCorrection', () => setLevel(moderator.id, 'new'));
    expect((await review(moderator, photo.id, 'reject')).status).toBe(403);
    expect(await waiting(photo.id)).not.toBeNull();
  });
});

describe('an account that an admin changes during a correction', () => {
  it('still corrects at once with a higher role', async () => {
    const photo = await published(trusted);
    during('correct', () => setLevel(trusted.id, 'moderator'));
    expect((await correct(trusted, photo.id, { caption: 'Summer' })).status).toBe(303);
    expect((await stored(photo.id)).caption).toBe('Summer');
    expect(await waiting(photo.id)).toBeNull();

    vi.restoreAllMocks();
    await moderate(photo.id, 'hide');
    during('correct', () => setLevel(trusted.id, 'admin'));
    expect((await correct(trusted, photo.id, { caption: 'Autumn' })).status).toBe(303);
    expect((await stored(photo.id)).caption).toBe('Autumn');
  });

  it('corrects its own photo only with a level that fits the state of the photo', async () => {
    const photo = await published(trusted);
    const outcomes = async (newPublishes: boolean) => {
      const seen: string[] = [];
      for (const level of TRUST_LEVELS) {
        await setLevel(trusted.id, level);
        const now = await stored(photo.id);
        const { status } = await photos().correct(
          now,
          { details: now, changed: ['caption'] },
          { actorId: trusted.id, region: null, now: new Date(), newId: () => crypto.randomUUID() },
          new D1RenderQueue(env.DB),
          { plannedAt: null, targets: [], heldUntil: 0, later: [] },
          { as: 'uploader', newPublishes },
        );
        seen.push(status);
      }
      return seen;
    };
    expect(await outcomes(false)).toEqual(['refused', 'changed', 'changed', 'changed']);
    expect(await outcomes(true)).toEqual(['changed', 'changed', 'changed', 'changed']);
    await moderate(photo.id, 'hide');
    for (const newPublishes of [false, true])
      expect(await outcomes(newPublishes)).toEqual(['refused', 'refused', 'changed', 'changed']);
  });

  it('writes nothing once it is suspended, and gets its text back', async () => {
    const form = { caption: 'Mine' };
    const correctIt = (visitor: Visitor, id: string) => correct(visitor, id, form);
    const writes = [
      { method: 'correct', level: 'trusted', isOwn: true, send: correctIt, status: 403 },
      { method: 'propose', level: 'new', isOwn: true, send: correctIt, status: 403 },
      { method: 'correct', level: 'moderator', isOwn: false, send: correctIt, status: 403 },
      {
        method: 'correct',
        level: 'trusted',
        isOwn: false,
        send: (visitor: Visitor, id: string) => review(visitor, id, 'approve'),
        status: 403,
      },
      {
        method: 'dropCorrection',
        level: 'trusted',
        isOwn: false,
        send: (visitor: Visitor, id: string) => review(visitor, id, 'reject'),
        status: 403,
      },
      { method: 'dropCorrection', level: 'new', isOwn: true, send: withdraw, status: 401 },
    ] as const;
    for (const [i, { method, level, isOwn, send, status }] of writes.entries()) {
      const visitor = await signedIn(level, { id: `u-suspended-${i}`, name: `Sue ${i}` });
      const photo = await published(isOwn ? visitor : newbie);
      const isFromNew = !isOwn || level === 'new';
      if (isFromNew) await correct(isOwn ? visitor : newbie, photo.id, { caption: 'Zebra' });
      const before = await waiting(photo.id);
      expect(before !== null).toBe(isFromNew);
      during(method, () => setStatus(visitor.id, 'suspended'));
      const response = await send(visitor, photo.id);
      expect(response.status, `write ${i}`).toBe(status);
      if (send === correctIt) expect(await response.text()).toContain('Caption: Mine');
      expect(await stored(photo.id)).toEqual(photo);
      expect(await waiting(photo.id)).toEqual(before);
      vi.restoreAllMocks();
    }
  });

  it('gets its text back, and no form, if it is suspended after a conflict', async () => {
    const photo = await published(newbie);
    during('propose', async () => {
      await correct(moderator, photo.id, { caption: 'Autumn' });
      const { find } = D1AccountRepository.prototype;
      vi.spyOn(D1AccountRepository.prototype, 'find').mockImplementationOnce(async function (
        this: D1AccountRepository,
        id: string,
      ) {
        await setStatus(newbie.id, 'suspended');
        return find.call(this, id);
      });
    });
    const response = await correct(newbie, photo.id, { caption: 'Zebra' });
    expect(response.status).toBe(403);
    const html = await response.text();
    expect(html).toContain('Caption: Zebra');
    expect(html).not.toContain('Autumn');
    expect(html).not.toContain('Send this correction');
  });
});

describe('the limit on corrections', () => {
  it('is that of edits, counted on its own, and gives the text back', async () => {
    const photo = await published(newbie);
    const limiter = new D1RateLimiter(env.DB);
    for (let i = 0; i < RATE_LIMITS.editNew.requests; i++)
      await limiter.take(`correction:${newbie.id}`, RATE_LIMITS.editNew, new Date());
    const response = await correct(newbie, photo.id, { caption: 'Zebra' });
    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    const html = await response.text();
    expect(html).toContain('photo corrections an hour');
    expect(html).toContain('value="Zebra"');
    expect(await waiting(photo.id)).toBeNull();
  });

  it('counts only what is stored, and lets a correction through if it fails', async () => {
    const photo = await published(newbie);
    const taken = () =>
      env.DB.prepare('SELECT count FROM rate_limits WHERE key = ?')
        .bind(`correction:${newbie.id}`)
        .first<number>('count');
    await correct(newbie, photo.id);
    await correct(newbie, photo.id, { description: '' });
    expect(await taken()).toBeNull();
    await proposed(photo);
    await proposed(photo);
    expect(await taken()).toBe(1);
    during('propose', () => moderate(photo.id, 'hide'));
    await correct(newbie, photo.id, { caption: 'Summer' });
    expect(await taken()).toBe(1);
    vi.restoreAllMocks();
    await moderate(photo.id, 'show');
    vi.spyOn(D1RateLimiter.prototype, 'take').mockRejectedValue(new Error('no database'));
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    await proposed(photo, { caption: 'Autumn' });
    expect(quiet).toHaveBeenCalled();
    expect((await waiting(photo.id))?.changes).toEqual({ caption: 'Autumn' });
  });
});

describe('migration 0028 on a site with photos', () => {
  const idOf = (letter: string) => letter.repeat(32);
  const add = (id: string, status: PhotoStatus) =>
    env.DB.prepare(
      `INSERT INTO photos (id, uploader_id, description, caption, width, height, widths, type,
         bytes, status, created_at, published_at)
       VALUES (?1, 'system', IIF(?2 = 'deleted', '', 'A map'), '', 10, 10, '[320]', 'image/png', 1,
         ?2, 'a', 'a')`,
    )
      .bind(id, status)
      .run();
  const wait = (id: string, changes = '{"caption":"Zebra"}') =>
    env.DB.prepare('INSERT INTO photo_corrections VALUES (?, ?, ?, ?)')
      .bind(id, id, changes, 'a')
      .run();

  it('removes a waiting correction also if the Worker from before deletes the photo', async () => {
    await reset();
    await applyD1Migrations(
      env.DB,
      env.TEST_MIGRATIONS.filter((m) => m.name < '0028'),
    );
    await add(idOf('a'), 'published');
    await add(idOf('b'), 'deleted');
    const all = () => env.DB.prepare('SELECT * FROM photos ORDER BY id').all();
    const before = (await all()).results;
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    expect((await all()).results).toEqual(before);

    await wait(idOf('a'));
    await expect(wait(idOf('b'))).rejects.toThrow(/a deleted photo has no correction/);
    await env.DB.prepare(
      `UPDATE photos SET status = 'deleted', version = version + 1, description = '', caption = '',
         author = NULL, license = NULL, license_url = NULL, source_url = NULL WHERE id = ?`,
    )
      .bind(idOf('a'))
      .run();
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM photo_corrections').first('n')).toBe(0);
  });

  it('takes one correction for each photo, with its changes as an object', async () => {
    await add(idOf('a'), 'published');
    await expect(wait(idOf('a'), '[]')).rejects.toThrow(/CHECK/);
    await wait(idOf('a'));
    await expect(wait(idOf('a'))).rejects.toThrow(/UNIQUE/);
  });
});
