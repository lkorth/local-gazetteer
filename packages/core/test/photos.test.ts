import { describe, expect, it } from 'vitest';
import type { PhotoAction, PhotoFormFields } from '../src/index.js';
import {
  EMPTY_PHOTO_FORM,
  MAX_PHOTO_DESCRIPTION,
  PHOTO_STATUSES,
  PHOTO_WIDTHS,
  TRUST_LEVELS,
  canSeePhotoFiles,
  checkPhotoAction,
  checkPhotoForm,
  decidePhotoStatus,
  isPhotoAction,
  isPhotoId,
  mayDoWithPhoto,
  photoActions,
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
    const fields = form({ description: ' A\n park ', maker: 'own', author: 'Someone' });
    expect(checkPhotoForm(fields, license)).toEqual({
      ok: true,
      details: {
        description: 'A park',
        caption: '',
        author: null,
        license: license.name,
        licenseUrl: license.url,
      },
    });
    expect(checkPhotoForm(fields, undefined)).toMatchObject({
      details: { license: null, licenseUrl: null },
    });
  });

  it('asks for the maker and the license of a photo by someone else', () => {
    const other = { description: 'A park', maker: 'other' };
    expect(errors(other)).toEqual([
      'Enter the photographer’s name.',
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
      },
    });
  });

  it('names every problem at once', () => {
    expect(errors({ caption: 'x'.repeat(1000) })).toEqual([
      'Describe the photo for people who can’t see it.',
      'The caption must be 300 characters or fewer.',
      'Say who took the photo.',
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
