import { describe, expect, it } from 'vitest';
import type { PhotoDetails, PhotoFormFields, PhotoStatus, TrustLevel } from '../src/index.js';
import {
  PHOTO_STATUSES,
  TRUST_LEVELS,
  areSameChanges,
  canReviewCorrection,
  changedDetails,
  changesToKeep,
  checkOptionalReason,
  checkPhotoCorrection,
  checkPhotoCorrectionForm,
  decidePhotoCorrection,
  photoCorrector,
  photoFormOf,
} from '../src/index.js';

// People correct the details of a photo on the site (decision 0024).

const siteLicense = { name: 'CC BY-SA 4.0', url: 'https://license.example/by-sa' };
const OWN: PhotoDetails = {
  description: 'A map',
  caption: 'Sheet 4',
  author: null,
  license: 'CC BY 3.0',
  licenseUrl: 'https://license.example/by-3',
  sourceUrl: null,
};
const OTHER: PhotoDetails = {
  ...OWN,
  author: 'Crane Maps',
  sourceUrl: 'https://maps.example/4',
};

describe('photoCorrector', () => {
  it('lets the uploader correct a photo in use, and moderators every one that exists', () => {
    const who = (id: string, status: PhotoStatus) =>
      TRUST_LEVELS.map((trustLevel) =>
        photoCorrector({ id, trustLevel }, { uploaderId: 'sam', status }),
      );
    for (const status of ['waiting', 'published'] as const)
      expect(who('sam', status)).toEqual(['uploader', 'uploader', 'uploader', 'uploader']);
    for (const status of ['rejected', 'hidden'] as const)
      expect(who('sam', status)).toEqual([null, null, 'uploader', 'uploader']);
    for (const status of PHOTO_STATUSES.filter((one) => one !== 'deleted'))
      expect(who('ann', status)).toEqual([null, null, 'moderator', 'moderator']);
    for (const id of ['sam', 'ann']) expect(who(id, 'deleted')).toEqual([null, null, null, null]);
  });
});

describe('decidePhotoCorrection', () => {
  const decide = (
    status: PhotoStatus,
    trustLevel: TrustLevel,
    account: 'active' | 'suspended' = 'active',
    publishedEditCount = 0,
  ) =>
    decidePhotoCorrection(
      { status },
      { trustLevel, publishedEditCount, status: account },
      { editsUntilTrusted: 3 },
    );

  it('makes the corrections of new accounts wait, but not while the photo itself waits', () => {
    expect(decide('published', 'new')).toBe('waiting');
    expect(decide('waiting', 'new')).toBe('published');
    // As for a new photo.
    expect(decide('published', 'new', 'active', 3)).toBe('published');
    for (const level of ['trusted', 'moderator', 'admin'] as const)
      expect(decide('published', level)).toBe('published');
    for (const status of ['waiting', 'published'] as const)
      expect(decide(status, 'admin', 'suspended')).toBe('refused');
  });
});

describe('checkPhotoCorrectionForm', () => {
  const send = (
    photo: PhotoDetails,
    fields: Partial<PhotoFormFields>,
    by: 'uploader' | 'moderator' = 'uploader',
  ) => checkPhotoCorrectionForm(photo, { ...photoFormOf(photo), ...fields }, { by, siteLicense });

  it('changes nothing if nobody changed the form', () => {
    for (const photo of [
      OWN,
      OTHER,
      { ...OTHER, sourceUrl: null },
      { ...OWN, license: null, licenseUrl: null },
    ])
      for (const by of ['uploader', 'moderator'] as const)
        expect(send(photo, {}, by)).toEqual({ ok: true, details: photo, changed: [] });
  });

  it('keeps the license of an own photo, also if the site has another one now', () => {
    expect(send(OWN, { caption: 'Sheet 5', license: 'ignored', author: 'ignored' })).toEqual({
      ok: true,
      details: { ...OWN, caption: 'Sheet 5' },
      changed: ['caption'],
    });
  });

  it('asks for the license again if someone else made the photo', () => {
    for (const by of ['uploader', 'moderator'] as const) {
      expect(send(OWN, { maker: 'other', author: 'Crane Maps' }, by)).toEqual({
        ok: false,
        errors: ['Name the photo’s license, or say who gave you permission.'],
      });
      const license = 'Public domain';
      expect(send(OWN, { maker: 'other', author: 'Crane Maps', license }, by)).toMatchObject({
        ok: true,
        details: { author: 'Crane Maps', license, licenseUrl: null },
        changed: ['author', 'license', 'licenseUrl'],
      });
    }
  });

  it('lets only the uploader say that a photo is their own', () => {
    expect(send(OTHER, { maker: 'own' })).toEqual({
      ok: true,
      details: {
        ...OTHER,
        author: null,
        license: siteLicense.name,
        licenseUrl: siteLicense.url,
        sourceUrl: null,
      },
      changed: ['author', 'license', 'licenseUrl', 'sourceUrl'],
    });
    expect(send(OTHER, { maker: 'own' }, 'moderator')).toEqual({
      ok: false,
      errors: ['Only the person who uploaded the photo can say that they made it.'],
    });
  });

  it('needs no choice from a moderator if the uploader said that someone else made it', () => {
    expect(send(OTHER, { maker: '', author: 'Quill' }, 'moderator')).toMatchObject({
      ok: true,
      changed: ['author'],
    });
    expect(send(OTHER, { maker: '' })).toEqual({ ok: false, errors: ['Say who made the photo.'] });
    expect(send(OWN, { maker: '' }, 'moderator')).toMatchObject({ ok: false });
  });

  it('drops the address of a license together with that license', () => {
    expect(send(OTHER, { license: ' CC  BY 3.0 ', caption: '' })).toMatchObject({
      changed: ['caption'],
      details: { licenseUrl: OTHER.licenseUrl },
    });
    expect(send(OTHER, { license: 'Public domain' })).toMatchObject({
      changed: ['license', 'licenseUrl'],
      details: { license: 'Public domain', licenseUrl: null },
    });
  });

  it('has the checks of an upload', () => {
    expect(send(OTHER, { description: ' ', sourceUrl: 'javascript:alert(1)' })).toEqual({
      ok: false,
      errors: [
        'Describe the photo for people who can’t see it.',
        'Enter the full web address of the original, starting with https:// or http://.',
      ],
    });
  });
});

describe('a correction that waits', () => {
  const keep = (photo: PhotoDetails, changes: Partial<PhotoDetails>) => {
    const checked = checkPhotoCorrection(photo, changes);
    if (!checked.ok) throw new Error(checked.errors.join());
    return changesToKeep(photo, checked);
  };

  it('has only the details that change', () => {
    expect(keep(OTHER, { caption: 'Sheet 5', author: OTHER.author })).toEqual({
      caption: 'Sheet 5',
    });
    // So what a moderator corrects meanwhile stays.
    const now = { ...OTHER, author: 'Crane & Sons' };
    expect(checkPhotoCorrection(now, { caption: 'Sheet 5' })).toMatchObject({
      details: { ...now, caption: 'Sheet 5' },
      changed: ['caption'],
    });
  });

  it('keeps the address of a license with it, and the maker with the license', () => {
    const plain = { ...OTHER, licenseUrl: null };
    expect(keep(plain, { license: 'Public domain' })).toEqual({
      license: 'Public domain',
      licenseUrl: null,
    });
    const own = { author: null, license: null, licenseUrl: null, sourceUrl: null };
    const nowOwn = keep({ ...plain, sourceUrl: null }, own);
    expect(nowOwn).toEqual(own);
    // Without the source, this would break a rule after someone added one.
    expect(checkPhotoCorrection(OTHER, nowOwn)).toMatchObject({ ok: true });
  });

  it('names what is different now', () => {
    expect(changedDetails(OTHER, { caption: 'Sheet 4', sourceUrl: null })).toEqual(['sourceUrl']);
    expect(changedDetails(OTHER, {})).toEqual([]);
    expect(areSameChanges({ caption: 'a' }, { caption: 'a' })).toBe(true);
    expect(areSameChanges({ caption: 'a' }, { caption: 'a', sourceUrl: null })).toBe(false);
  });

  it('is for reviewers other than its author, and only while the photo is public', () => {
    const may = (id: string, status: PhotoStatus = 'published') =>
      TRUST_LEVELS.map((trustLevel) =>
        canReviewCorrection({ id, trustLevel }, { uploaderId: 'sam', status }),
      );
    expect(may('ann')).toEqual([false, true, true, true]);
    expect(may('sam')).toEqual([false, false, false, false]);
    expect(may('ann', 'hidden')).toEqual([false, false, false, false]);
  });
});

describe('checkOptionalReason', () => {
  it('takes no reason, and not a long one', () => {
    expect(checkOptionalReason(' \n')).toEqual({ reason: '', errors: [] });
    expect(checkOptionalReason(' No. ')).toEqual({ reason: 'No.', errors: [] });
    expect(checkOptionalReason('x'.repeat(501)).errors).toHaveLength(1);
  });
});
