import { describe, expect, it } from 'vitest';
import type { PhotoAction, PhotoDetails, PhotoFormFields } from '../src/index.js';
import {
  EMPTY_PHOTO_FORM,
  MAX_PHOTO_DESCRIPTION,
  MAX_PHOTO_URL,
  PHOTO_STATUSES,
  PHOTO_WIDTHS,
  TRUST_LEVELS,
  canSeePhotoFiles,
  checkPhotoAction,
  checkPhotoCorrection,
  checkPhotoDetails,
  checkPhotoForm,
  decidePhotoStatus,
  isPhotoAction,
  isPhotoId,
  mayDoWithPhoto,
  photoActions,
  photoCredit,
  photoFileInPath,
  photoFilePath,
  photoFilePaths,
  photoFileSize,
  photoFilesFor,
  photoIdInPath,
  photoPath,
  photoWidths,
  routesFor,
  statusAfter,
} from '../src/index.js';
import { testConfig } from '../src/testing/index.js';

const id = '0123456789abcdef'.repeat(2);

describe('the sizes of a photo', () => {
  it('has a small one for lists, and none wider than 2,400 pixels', () => {
    expect(PHOTO_WIDTHS[0]).toBe(320);
    expect(Math.max(...PHOTO_WIDTHS)).toBe(2400);
    expect([...PHOTO_WIDTHS]).toEqual([...PHOTO_WIDTHS].sort((a, b) => a - b));
  });

  it.each([
    [1, [320]],
    [320, [320]],
    [321, [320, 800]],
    [800, [320, 800]],
    [1200, [320, 800, 1600]],
    [2400, [320, 800, 1600, 2400]],
    [9000, [320, 800, 1600, 2400]],
  ])('has each smaller size and the first that holds all of %i pixels', (width, expected) => {
    expect(photoWidths(width)).toEqual(expected);
  });

  it('is never larger than the photo, and never without a height', () => {
    expect(photoFileSize({ width: 1200, height: 900 }, 1600)).toEqual({ width: 1200, height: 900 });
    expect(photoFileSize({ width: 1200, height: 900 }, 320)).toEqual({ width: 320, height: 240 });
    expect(photoFileSize({ width: 9000, height: 2 }, 320)).toEqual({ width: 320, height: 1 });
  });

  it('has the next larger one for a width that is gone, or else the largest', () => {
    const instead = (widths: number[], width: number) =>
      photoFilesFor(widths, { width, format: 'webp' }).map((file) => file.width);
    expect(instead([320, 800], 500)).toEqual([800]);
    expect(instead([320, 800], 2400)).toEqual([800]);
    expect(instead([], 320)).toEqual([]);
  });

  it('has a WebP file in place of a JPEG file that is not there', () => {
    expect(photoFilesFor([320, 800, 1600], { width: 1200, format: 'jpg' })).toEqual([
      { width: 1200, format: 'jpg' },
      { width: 1600, format: 'webp' },
    ]);
  });
});

describe('the addresses of a photo', () => {
  it('lead back to the photo', () => {
    expect(photoIdInPath(photoPath(id))).toBe(id);
    for (const file of [
      { width: 800, format: 'webp' },
      { width: 1200, format: 'jpg' },
    ] as const)
      expect(photoFileInPath(photoFilePath(id, file))).toEqual({ id, ...file });
  });

  it.each([
    `/media/${id}`,
    `/media/${id}-801.webp`,
    `/media/${id}-0800.webp`,
    `/media/${id}-800.jpg`,
    `/media/${id}-1200.webp`,
    `/media/${id}-1200.jpeg`,
    `/media/${id.toUpperCase()}-800.webp`,
    `/media/${id.slice(1)}-800.webp`,
    `/media/../${id}-800.webp`,
    `/media-originals/${id}`,
  ])('has no file at %s', (path) => {
    expect(photoFileInPath(path)).toBeNull();
  });

  it('takes only an id of 32 hexadecimal digits', () => {
    for (const value of ['', 'x', `${id}0`, `${id}\n`, id.toUpperCase()])
      expect(isPhotoId(value)).toBe(false);
    expect(isPhotoId(id)).toBe(true);
  });

  it('go together in a purge', () => {
    const routes = routesFor(testConfig);
    expect(photoFilePaths(id)).toHaveLength(PHOTO_WIDTHS.length + 1);
    expect(photoFilePaths(id)).toContain(`/media/${id}-1200.jpg`);
    expect(routes.targetCacheTags({ kind: 'photo', id })).toEqual([
      'html',
      `path:/media/${id}`,
      ...photoFilePaths(id).map((path) => `path:${path}`),
    ]);
  });
});

describe('checkPhotoForm', () => {
  const license = { name: 'CC BY-SA 4.0', url: 'https://license.example/by-sa' };
  const form = (fields: Partial<PhotoFormFields>) => ({ ...EMPTY_PHOTO_FORM, ...fields });
  const errors = (fields: Partial<PhotoFormFields>) => {
    const result = checkPhotoForm(form(fields), license);
    return result.ok ? [] : result.errors;
  };

  it('gives the own photo of the uploader the license of the site', () => {
    // The other fields can still have what someone typed before they changed their mind.
    const fields = form({
      description: ' A\n park ',
      maker: 'own',
      author: 'Someone',
      sourceUrl: 'javascript:alert(1)',
    });
    expect(checkPhotoForm(fields, license)).toEqual({
      ok: true,
      details: {
        description: 'A park',
        caption: '',
        author: null,
        license: license.name,
        licenseUrl: license.url,
        sourceUrl: null,
      },
    });
    expect(checkPhotoForm(fields, undefined)).toMatchObject({
      details: { license: null, licenseUrl: null },
    });
  });

  it('asks for the maker and the license of a photo by someone else', () => {
    const other = { description: 'A park', maker: 'other' };
    expect(errors(other)).toEqual([
      'Enter the maker’s name.',
      'Name the photo’s license, or say who gave you permission.',
    ]);
    expect(
      checkPhotoForm(form({ ...other, author: 'Sam', license: 'Sam said yes' }), license),
    ).toEqual({
      ok: true,
      details: {
        description: 'A park',
        caption: '',
        author: 'Sam',
        license: 'Sam said yes',
        licenseUrl: null,
        sourceUrl: null,
      },
    });
  });

  it('names every problem at once', () => {
    expect(errors({ caption: 'x'.repeat(1000) })).toEqual([
      'Describe the photo for people who can’t see it.',
      'The caption must be 300 characters or fewer.',
      'Say who made the photo.',
    ]);
    expect(errors({ description: 'x'.repeat(MAX_PHOTO_DESCRIPTION + 1), maker: 'own' })).toEqual([
      'The description must be 500 characters or fewer.',
    ]);
  });

  it('removes characters that nobody sees', () => {
    expect(errors({ description: ' \u202e\u0000\u200f ', maker: 'own' })).toHaveLength(1);
    expect(
      checkPhotoForm(form({ description: 'A \u202epark', maker: 'own' }), license),
    ).toMatchObject({ details: { description: 'A park' } });
  });
});

describe('the web address of an original', () => {
  const details = { description: 'A map', caption: '', license: 'Free', licenseUrl: null };
  const check = (sourceUrl: string | null, author: string | null = 'Sam') => {
    const checked = checkPhotoDetails({ ...details, author, sourceUrl });
    return checked.ok
      ? { ok: true, url: checked.details.sourceUrl }
      : { ok: false, error: checked.errors.join() };
  };

  it.each([
    [null, null],
    ['', null],
    [' \n ', null],
    ['https://maps.example/sheets/4?year=1912#north', undefined],
    ['http://maps.example/', undefined],
    // The way browsers write it, so the same address is always the same text.
    [' HTTPS://Maps.example \n', 'https://maps.example/'],
    ['https://maps.example/Müller', 'https://maps.example/M%C3%BCller'],
    ['https://maps.example/"><b>', 'https://maps.example/%22%3E%3Cb%3E'],
    // A mark that turns the text around it goes away, as in every other field.
    ['https://maps.example/\u202egpj.exe', 'https://maps.example/gpj.exe'],
    ['http://192.0.2.7:8080/1', undefined],
    ['http://[2001:db8::7]/1', undefined],
  ])('takes %j', (given, expected) => {
    expect(check(given)).toEqual({ ok: true, url: expected === undefined ? given : expected });
  });

  it.each([
    'javascript:alert(1)',
    'JavaScript://maps.example/%0aalert(1)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'blob:https://maps.example/1',
    'ftp://maps.example/1',
    'mailto:sam@maps.example',
    '/media/1',
    '//maps.example/1',
    'maps.example/1',
    'https:maps.example/1',
    'https:/maps.example/1',
    'https:///maps.example/1',
    'https:\\\\maps.example/1',
    'https://',
    'https://maps.example:port/',
    'https://maps.example/a b',
    'https://maps.example/a\nb',
    'https://maps\t.example/',
    'https://maps.example/a\u0000b',
    'https://maps.example/\u200b1',
    'https://maps\u00ad.example/',
    'https://maps.example/\ud800',
    // Hosts that no site on the web has.
    'https://.',
    'https://..',
    'https://%2e/',
    'https://a..b/',
    'https://.example/',
    'https://maps.example./',
    'https://maps/',
    'https://localhost:8787/',
    // The host loses the character that nobody sees, and starts with a dot.
    'https://\u034f.example/',
  ])('refuses %j', (given) => {
    expect(check(given)).toEqual({
      ok: false,
      error: 'Enter the full web address of the original, starting with https:// or http://.',
    });
  });

  it('refuses one with a user name or a password', () => {
    for (const user of ['sam', 'sam:secret', ':secret', 'maps.example%2F'])
      expect(check(`https://${user}@evil.example/`)).toEqual({
        ok: false,
        error: 'The web address of the original can’t have a user name or password in it.',
      });
  });

  it('refuses one that is too long, as it was given or as it is stored', () => {
    const start = 'https://maps.example/';
    const error = 'The web address of the original must be 2000 characters or fewer.';
    const longest = start + 'x'.repeat(MAX_PHOTO_URL - start.length);
    expect(check(longest)).toEqual({ ok: true, url: longest });
    expect(check(`${longest}x`)).toEqual({ ok: false, error });
    expect(check(start + 'x'.repeat(5_000_000))).toEqual({ ok: false, error });
    expect(check(start + 'ü'.repeat(1000))).toEqual({ ok: false, error });
  });

  it('is only for a photo by someone else', () => {
    expect(check('https://maps.example/', null)).toEqual({
      ok: false,
      error: 'Only a photo by someone else can have the web address of an original.',
    });
    expect(check(null, null).ok).toBe(true);
  });

  it('comes with the form, whose other problems it joins', () => {
    const form = { ...EMPTY_PHOTO_FORM, description: 'A map', maker: 'other', author: 'Sam' };
    const send = (fields: Partial<PhotoFormFields>) =>
      checkPhotoForm({ ...form, ...fields }, undefined);
    expect(send({ license: 'Free', sourceUrl: 'https://maps.example' })).toMatchObject({
      details: { author: 'Sam', sourceUrl: 'https://maps.example/' },
    });
    expect(send({ sourceUrl: 'maps' })).toMatchObject({
      errors: [
        'Name the photo’s license, or say who gave you permission.',
        'Enter the full web address of the original, starting with https:// or http://.',
      ],
    });
  });
});

describe('the credit', () => {
  it('calls only an own photo a photo', () => {
    expect(photoCredit({ author: null, uploaderName: 'Dot' })).toBe('Photo by Dot');
    expect(photoCredit({ author: 'Crane Maps', uploaderName: 'Dot' })).toBe('By Crane Maps');
  });
});

describe('checkPhotoCorrection', () => {
  const before: PhotoDetails = {
    description: 'A map',
    caption: '',
    author: 'Sam',
    license: 'CC BY 4.0',
    licenseUrl: 'https://license.example/by',
    sourceUrl: null,
  };
  const correct = (changes: Partial<PhotoDetails>, photo: PhotoDetails = before) =>
    checkPhotoCorrection(photo, changes);
  const errors = (changes: Partial<PhotoDetails>, photo?: PhotoDetails) => {
    const result = correct(changes, photo);
    return result.ok ? [] : result.errors;
  };

  it('changes only the details that it gets, and names those that are different', () => {
    expect(
      correct({ sourceUrl: ' https://maps.example ', caption: 'Of\n1912', author: 'Sam' }),
    ).toEqual({
      ok: true,
      details: { ...before, sourceUrl: 'https://maps.example/', caption: 'Of 1912' },
      changed: ['caption', 'sourceUrl'],
    });
  });

  it('changes nothing with the values that are there already', () => {
    expect(correct({})).toEqual({ ok: true, details: before, changed: [] });
    const changes = { sourceUrl: 'HTTPS://maps.example/Ü' };
    const first = correct(changes);
    if (!first.ok) throw new Error(first.errors.join());
    expect(first.changed).toEqual(['sourceUrl']);
    expect(correct(changes, first.details)).toMatchObject({ changed: [] });
  });

  it('takes nothing else, whatever a script passes', () => {
    const photo = { ...before, status: 'hidden' } as PhotoDetails;
    const changes = { status: 'published', caption: 'x' } as Partial<PhotoDetails>;
    expect(correct(changes, photo)).toEqual({
      ok: true,
      details: { ...before, caption: 'x' },
      changed: ['caption'],
    });
  });

  it('takes a detail away with null, or with an empty text', () => {
    expect(correct({ licenseUrl: null })).toMatchObject({ details: { licenseUrl: null } });
    const withSource = { ...before, sourceUrl: 'https://maps.example/' };
    for (const sourceUrl of [null, ''])
      expect(correct({ sourceUrl }, withSource)).toMatchObject({
        details: { sourceUrl: null },
        changed: ['sourceUrl'],
      });
  });

  it('has the rules of an upload for the result', () => {
    expect(errors({ description: ' ', author: '', license: null, licenseUrl: null })).toEqual([
      'Describe the photo for people who can’t see it.',
      'Enter the maker’s name.',
      'Name the photo’s license, or say who gave you permission.',
    ]);
    expect(errors({ licenseUrl: 'javascript:alert(1)' })).toEqual([
      'Enter the full web address of the license, starting with https:// or http://.',
    ]);
    // What nobody gave counts too: the photo of the uploader has no original somewhere else.
    expect(errors({ author: null }, { ...before, sourceUrl: 'https://maps.example/' })).toEqual([
      'Only a photo by someone else can have the web address of an original.',
    ]);
    expect(errors({ author: null, license: null })).toEqual([
      'Name the license that the web address belongs to.',
    ]);
  });

  it('never leaves the license of the uploader on the work of someone else', () => {
    const own = { ...before, author: null };
    expect(errors({ author: 'Sam' }, own)).toEqual([
      'Give the license of the photo too, or who gave permission, because someone else made it.',
    ]);
    // The same license, if the script says so.
    expect(errors({ author: 'Sam', license: before.license }, own)).toEqual([]);
    expect(errors({ author: 'Sam', license: 'Sam said yes', licenseUrl: null }, own)).toEqual([]);
    expect(errors({ author: 'Ann' })).toEqual([]);
  });

  it('never leaves the web address of another license', () => {
    expect(errors({ license: 'Public domain' })).toEqual([
      'Give the web address of the new license too, or null if it has none.',
    ]);
    expect(errors({ license: before.license })).toEqual([]);
    expect(errors({ license: 'Public domain', licenseUrl: null })).toEqual([]);
    expect(errors({ license: 'Public domain' }, { ...before, licenseUrl: null })).toEqual([]);
  });
});

describe('who may do what with a photo', () => {
  it('follows the edits of the uploader', () => {
    const { moderation } = testConfig;
    const status = (trustLevel: 'new' | 'trusted', publishedEditCount: number) =>
      decidePhotoStatus({ trustLevel, publishedEditCount, status: 'active' }, moderation);
    expect(status('new', 0)).toBe('waiting');
    expect(status('new', moderation.editsUntilTrusted)).toBe('published');
    expect(status('trusted', 0)).toBe('published');
    expect(
      decidePhotoStatus(
        { trustLevel: 'admin', publishedEditCount: 9, status: 'suspended' },
        moderation,
      ),
    ).toBe('refused');
  });

  it('gives each role its actions in each state', () => {
    const table = PHOTO_STATUSES.map((status) =>
      TRUST_LEVELS.map((level) => photoActions(level, status).join(' ')),
    );
    const review = 'approve reject';
    expect(TRUST_LEVELS).toEqual(['new', 'trusted', 'moderator', 'admin']);
    expect(Object.fromEntries(PHOTO_STATUSES.map((status, i) => [status, table[i]]))).toEqual({
      waiting: ['', review, review, `${review} delete`],
      published: ['', '', 'hide', 'hide delete'],
      rejected: ['', '', 'show', 'show delete'],
      hidden: ['', '', 'show', 'show delete'],
      deleted: ['', '', '', ''],
    });
  });

  it('shows the files to nobody after a photo is deleted', () => {
    for (const level of TRUST_LEVELS) expect(canSeePhotoFiles(level, 'deleted')).toBe(false);
    expect(canSeePhotoFiles('new', 'waiting')).toBe(false);
    expect(canSeePhotoFiles('trusted', 'waiting')).toBe(true);
    expect(canSeePhotoFiles('trusted', 'hidden')).toBe(false);
    expect(canSeePhotoFiles('moderator', 'hidden')).toBe(true);
  });

  it('asks for a reason unless someone reviews', () => {
    const needsReason = (action: PhotoAction) => checkPhotoAction(action, ' ').errors.length > 0;
    expect(['approve', 'reject', 'hide', 'show', 'delete'].filter(isPhotoAction)).toHaveLength(5);
    expect(needsReason('approve') || needsReason('reject')).toBe(false);
    expect(needsReason('hide') && needsReason('show') && needsReason('delete')).toBe(true);
    expect(checkPhotoAction('hide', ' Not a place ')).toEqual({
      reason: 'Not a place',
      errors: [],
    });
    expect(isPhotoAction('toString')).toBe(false);
    // Only the uploader does this, so no form for moderators can ask for it.
    expect(isPhotoAction('delete-own')).toBe(false);
    expect(TRUST_LEVELS.some((level) => mayDoWithPhoto(level, 'delete-own'))).toBe(false);
    expect(statusAfter('hide')).toBe('hidden');
  });
});
