import type { ModerationConfig, SiteConfig } from './config.js';
import type { AuthorStanding } from './moderation.js';
import { canReview } from './moderation.js';
import { oneLine } from './one-line.js';
import type { TrustLevel } from './page.js';
import type {
  Photo,
  PhotoCorrection,
  PhotoDetail,
  PhotoDetails,
  PhotoFormFields,
} from './photos.js';
import {
  PHOTO_DETAILS,
  canModeratePhotos,
  checkPhotoCorrection,
  checkPhotoForm,
  decidePhotoStatus,
} from './photos.js';

/** How people correct the details of a photo on the site (decision 0024). */

/** As whom someone corrects a photo. Only the uploader can say that a photo is their own work. */
export type PhotoCorrector = 'uploader' | 'moderator';

/**
 * As whom this account can correct the photo, or null if it can't. A photo that was rejected or
 * hidden is off the site, so only moderators and admins correct it, before they show it again.
 */
export function photoCorrector(
  account: { id: string; trustLevel: TrustLevel },
  photo: Pick<Photo, 'uploaderId' | 'status'>,
): PhotoCorrector | null {
  if (photo.status === 'deleted') return null;
  const isModerator = canModeratePhotos(account.trustLevel);
  if (account.id !== photo.uploaderId) return isModerator ? 'moderator' : null;
  const isInUse = photo.status === 'waiting' || photo.status === 'published';
  return isInUse || isModerator ? 'uploader' : null;
}

/**
 * What happens to a correction. It follows the rule for new photos. While the photo itself waits
 * for review, nobody but reviewers sees it, so the correction applies at once.
 */
export function decidePhotoCorrection(
  { status }: Pick<Photo, 'status'>,
  author: AuthorStanding,
  moderation: ModerationConfig,
): 'published' | 'waiting' | 'refused' {
  const decided = decidePhotoStatus(author, moderation);
  return decided === 'waiting' && status === 'waiting' ? 'published' : decided;
}

/** What the form says before anyone changes it. The license of an own photo has no field. */
export function photoFormOf(details: PhotoDetails): PhotoFormFields {
  const { description, caption, author, license, sourceUrl } = details;
  return author === null
    ? { description, caption, maker: 'own', author: '', license: '', sourceUrl: '' }
    : {
        description,
        caption,
        maker: 'other',
        author,
        license: license ?? '',
        sourceUrl: sourceUrl ?? '',
      };
}

/** Checks the form with the corrected details against what the photo says now. */
export function checkPhotoCorrectionForm(
  photo: PhotoDetails,
  form: PhotoFormFields,
  { by, siteLicense }: { by: PhotoCorrector; siteLicense: SiteConfig['contentLicense'] },
): PhotoCorrection {
  const { description, caption } = form;
  if (by === 'moderator' && photo.author !== null) {
    if (form.maker === 'own')
      return {
        ok: false,
        errors: ['Only the person who uploaded the photo can say that they made it.'],
      };
    // The form of a moderator has no choice then.
    return checkPhotoCorrection(photo, byOther(photo, form));
  }
  if (form.maker === 'other') return checkPhotoCorrection(photo, byOther(photo, form));
  // An own photo keeps the license that its uploader agreed to, whatever the site has now.
  if (form.maker === 'own' && photo.author === null)
    return checkPhotoCorrection(photo, { description, caption });
  const checked = checkPhotoForm(form, siteLicense);
  return checked.ok ? checkPhotoCorrection(photo, checked.details) : checked;
}

/** The form has no field for the address of a license, so a new license comes without one. */
function byOther(
  photo: PhotoDetails,
  { description, caption, author, license, sourceUrl }: PhotoFormFields,
): PhotoDetails {
  const isSameLicense = photo.author !== null && oneLine(license) === photo.license;
  const licenseUrl = isSameLicense ? photo.licenseUrl : null;
  return { description, caption, author, license, licenseUrl, sourceUrl };
}

// A correction that waits for review

/** The details that a correction changes, with their new values. */
export type PhotoChanges = Partial<PhotoDetails>;

/** A correction by a new account, which readers don't see before someone approves it. */
export interface WaitingCorrection {
  /** Random, and another one for each correction, so an old form is noticed. */
  id: string;
  changes: PhotoChanges;
  createdAt: string;
}

/**
 * What to keep of a correction until someone approves it: only the details that change, so that a
 * moderator can correct the others meanwhile. The maker and the license belong together if the photo
 * turns out to be someone else's or the uploader's own.
 */
export function changesToKeep(
  photo: PhotoDetails,
  { details, changed }: { details: PhotoDetails; changed: readonly PhotoDetail[] },
): PhotoChanges {
  const names = new Set<PhotoDetail>(changed);
  if (names.has('author') && (photo.author === null || details.author === null))
    for (const name of ['license', 'licenseUrl', 'sourceUrl'] as const) names.add(name);
  // The address of a license leads to that license, so it never stays with another one.
  if (names.has('license')) names.add('licenseUrl');
  return Object.fromEntries(
    PHOTO_DETAILS.filter((name) => names.has(name)).map((name) => [name, details[name]]),
  );
}

/** The details that would be different after these changes. */
export const changedDetails = (photo: PhotoDetails, changes: PhotoChanges): PhotoDetail[] =>
  PHOTO_DETAILS.filter((name) => changes[name] !== undefined && changes[name] !== photo[name]);

/** True if both change the same details to the same values. */
export const areSameChanges = (a: PhotoChanges, b: PhotoChanges): boolean =>
  PHOTO_DETAILS.every((name) => a[name] === b[name]);

/** Reviewers decide about the corrections of public photos, and never about their own. */
export const canReviewCorrection = (
  account: { id: string; trustLevel: TrustLevel },
  photo: Pick<Photo, 'uploaderId' | 'status'>,
): boolean =>
  canReview(account.trustLevel) && photo.status === 'published' && photo.uploaderId !== account.id;

/** What happened to the details of a photo, as the audit log names it. */
export type PhotoCorrectionStep =
  /** They changed at once. */
  | 'correct'
  /** The uploader sent a correction that waits. */
  | 'propose-correction'
  | 'withdraw-correction'
  | 'approve-correction'
  | 'reject-correction';

export const PHOTO_CORRECTION_STEPS = [
  'correct',
  'propose-correction',
  'withdraw-correction',
  'approve-correction',
  'reject-correction',
] as const satisfies readonly PhotoCorrectionStep[];
