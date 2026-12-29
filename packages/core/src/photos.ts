import { checkReason } from './accounts.js';
import type { ModerationConfig, SiteConfig } from './config.js';
import type { PhotoProblem } from './photo-file.js';
import type { AuthorStanding } from './moderation.js';
import { canReview, decideRevisionStatus } from './moderation.js';
import type { TrustLevel } from './page.js';

/** What a photo is, who may do what with it, and where its files are (decision 0024). */

/** The largest file. The binding that makes the sizes takes no more. */
export const MAX_PHOTO_BYTES = 20 * 1000 * 1000;
/** The most pixels, and the longest side. A small file can hold a picture that fills the memory. */
export const MAX_PHOTO_PIXELS = 60_000_000;
export const MAX_PHOTO_SIDE = 12_000;

/**
 * The widths of the WebP files that the site makes of each photo: the first one is for lists, the
 * last one for the page of the photo. After a change here or to the JPEG file, `remakePhotoSizes` in
 * server makes the files of the photos that exist already.
 */
export const PHOTO_WIDTHS = [320, 800, 1600, 2400] as const satisfies readonly number[];
/**
 * The width of the one JPEG file of a photo. It's for browsers without WebP, whatever size they
 * need, and for the previews of links, where services ask for about this width.
 */
export const PHOTO_JPEG_WIDTH = 1200;
/**
 * Widths that WebP files or the JPEG file had before. Pages that a browser kept can still ask for
 * them, and get the next size.
 */
export const FORMER_PHOTO_WIDTHS: readonly number[] = [];

/**
 * - `waiting`: only its uploader and those who review see it.
 * - `published`: everyone sees it.
 * - `rejected`: it waited, and was never public.
 * - `hidden`: it was public, and a moderator took it off the site.
 * - `deleted`: its files are gone for good.
 */
export const PHOTO_STATUSES = ['waiting', 'published', 'rejected', 'hidden', 'deleted'] as const;
export type PhotoStatus = (typeof PHOTO_STATUSES)[number];

/** What the uploader says about a photo. Empty after the photo is deleted. */
export interface PhotoDetails {
  /** For people who cannot see the photo. */
  description: string;
  caption: string;
  /** Who made the photo, or null for the uploader. */
  author: string | null;
  /** The license, or who gave permission. Null if the site has no license for own photos. */
  license: string | null;
  /** Only for the license of the site. */
  licenseUrl: string | null;
}

export interface Photo extends PhotoDetails {
  id: string;
  uploaderId: string;
  uploaderName: string;
  width: number;
  height: number;
  /** The widths, from `PHOTO_WIDTHS`, that have a file. */
  widths: readonly number[];
  status: PhotoStatus;
  /** Higher after every change of the status, so an old form is noticed. */
  version: number;
  createdAt: string;
  /** When it was public for the first time, or null if it never was. */
  publishedAt: string | null;
  /** Who deleted it, or null if it still exists. */
  deletedBy: 'uploader' | 'admin' | null;
}

/** What a page needs to know to show a picture of a photo, without a word about it. */
export type PhotoPicture = Pick<Photo, 'id' | 'width' | 'height' | 'widths'>;

/** The formats of the files, as the end of their names. */
export type PhotoFormat = 'webp' | 'jpg';
export const PHOTO_FORMATS = {
  webp: 'image/webp',
  jpg: 'image/jpeg',
} as const satisfies Record<PhotoFormat, string>;

/** One file of a photo, except the original. */
export interface PhotoFile {
  width: number;
  format: PhotoFormat;
}

/** The person whom the photo names as its maker. */
export const photoMaker = (photo: Pick<Photo, 'author' | 'uploaderName'>) =>
  photo.author ?? photo.uploaderName;

/** True if readers know the photo, also if it was removed since. */
export const wasPublic = (photo: Pick<Photo, 'publishedAt'>) => photo.publishedAt !== null;

/** The widths to make for a photo: every smaller one, and the first that holds all of it. */
export function photoWidths(width: number, all: readonly number[] = PHOTO_WIDTHS): number[] {
  return all.filter((_, i) => i === 0 || (all[i - 1] ?? 0) < width);
}

/** The real size of the file with this width. A file is never larger than the photo. */
export function photoFileSize(
  photo: Pick<Photo, 'width' | 'height'>,
  fileWidth: number,
): { width: number; height: number } {
  const width = Math.min(fileWidth, photo.width);
  return { width, height: Math.max(1, Math.round((photo.height * width) / photo.width)) };
}

// Addresses

export const PHOTO_PREFIX = '/media/';
const PHOTO_ID = '[0-9a-f]{32}';
const PHOTO_PATH = new RegExp(`^${PHOTO_PREFIX}(${PHOTO_ID})$`);
const PHOTO_FILE_PATH = new RegExp(`^${PHOTO_PREFIX}(${PHOTO_ID})-([^/]+)$`);

/**
 * True for the id of a photo. An id is random. It is no hash of the file, because then anyone could
 * find out whether the site has a file.
 */
export const isPhotoId = (value: string) => new RegExp(`^${PHOTO_ID}$`).test(value);

/** The public page of a photo. */
export const photoPath = (id: string) => `${PHOTO_PREFIX}${id}`;

export const photoIdInPath = (path: string) => PHOTO_PATH.exec(path)?.[1] ?? null;

/** The name of a file, such as `800.webp`. */
export const photoFileName = ({ width, format }: PhotoFile) => `${width}.${format}`;

/** The file with this name, or null. */
export function photoFileFromName(name: string): PhotoFile | null {
  const [, digits, format] = /^([1-9]\d{0,4})\.(webp|jpg)$/.exec(name) ?? [];
  return digits === undefined ? null : { width: Number(digits), format: format as PhotoFormat };
}

/** The public address of one file of a photo. */
export const photoFilePath = (id: string, file: PhotoFile) =>
  `${photoPath(id)}-${photoFileName(file)}`;

/** The public addresses of all files that a photo can have, for a purge. */
export const photoFilePaths = (id: string) =>
  [
    ...[...PHOTO_WIDTHS, ...FORMER_PHOTO_WIDTHS].map(
      (width) => ({ width, format: 'webp' }) as const,
    ),
    ...[PHOTO_JPEG_WIDTH, ...FORMER_PHOTO_WIDTHS].map(
      (width) => ({ width, format: 'jpg' }) as const,
    ),
  ].map((file) => photoFilePath(id, file));

/**
 * The photo and the file in an address, or null. Only the addresses of `photoFilePaths` count: a
 * purge must know every address that the edge can hold.
 */
export function photoFileInPath(path: string): (PhotoFile & { id: string }) | null {
  const [, id, name = ''] = PHOTO_FILE_PATH.exec(path) ?? [];
  const file = photoFileFromName(name);
  return id !== undefined && file && photoFilePaths(id).includes(path) ? { id, ...file } : null;
}

/**
 * The files to look for when someone asks for one, the best first. The first one stands in for a
 * width that the photo does not have. A WebP file stands in for a JPEG file that is not there.
 */
export function photoFilesFor(
  widths: readonly number[],
  { width, format }: PhotoFile,
): PhotoFile[] {
  const nearest = widths.find((one) => one >= width) ?? widths.at(-1);
  return [
    ...(format === 'jpg' ? [{ width: PHOTO_JPEG_WIDTH, format }] : []),
    ...(nearest === undefined ? [] : [{ width: nearest, format: 'webp' } as const]),
  ];
}

// The form

export const MAX_PHOTO_DESCRIPTION = 500;
export const MAX_PHOTO_CAPTION = 300;
export const MAX_PHOTO_AUTHOR = 100;
export const MAX_PHOTO_LICENSE = 300;

/** What the form for a new photo holds, apart from the file. */
export interface PhotoFormFields {
  description: string;
  caption: string;
  /** `own` or `other`, or anything else before a choice. */
  maker: string;
  author: string;
  license: string;
}

export const EMPTY_PHOTO_FORM: PhotoFormFields = {
  description: '',
  caption: '',
  maker: '',
  author: '',
  license: '',
};

/** What to tell someone about a file that the site does not take. */
export const PHOTO_FILE_PROBLEMS = {
  missing: 'Choose a photo.',
  'no-length': 'Your browser didn’t say how large the photo is. Try another browser.',
  'too-large': `The photo is larger than ${MAX_PHOTO_BYTES / 1_000_000} MB. Make it smaller, then choose it again.`,
  type: 'This site can’t use that file. Choose a JPEG, PNG or WebP photo.',
  heif: 'This site can’t use HEIC or AVIF photos yet. Save it as a JPEG file, then choose that one.',
  animation: 'This site can’t use animations. Choose a still photo.',
  damaged:
    'The photo is damaged or didn’t arrive in one piece. Choose it again, or choose another one.',
  pixels: `The photo has too many pixels. Make it smaller than ${MAX_PHOTO_PIXELS / 1_000_000} megapixels, with at most ${MAX_PHOTO_SIDE.toLocaleString('en-US')} pixels on its longest side.`,
} as const satisfies Record<
  PhotoProblem | 'missing' | 'no-length' | 'too-large' | 'pixels',
  string
>;

export type PhotoFormResult = { ok: true; details: PhotoDetails } | { ok: false; errors: string[] };

/** Checks what someone says about a photo. Their own photo gets the license of the site. */
export function checkPhotoForm(
  form: PhotoFormFields,
  siteLicense: SiteConfig['contentLicense'],
): PhotoFormResult {
  const errors: string[] = [];
  const text = (value: string, max: number, name: string, missing?: string) => {
    const line = oneLine(value);
    if (!line && missing) errors.push(missing);
    if (line.length > max) errors.push(`${name} must be ${max} characters or fewer.`);
    return line;
  };
  const description = text(
    form.description,
    MAX_PHOTO_DESCRIPTION,
    'The description',
    'Describe the photo for people who can’t see it.',
  );
  const caption = text(form.caption, MAX_PHOTO_CAPTION, 'The caption');
  const about = { description, caption };
  if (form.maker === 'own')
    return result(errors, {
      ...about,
      author: null,
      license: siteLicense?.name ?? null,
      licenseUrl: siteLicense?.url ?? null,
    });
  // The other fields matter only after that choice.
  if (form.maker !== 'other') return { ok: false, errors: [...errors, 'Say who took the photo.'] };
  const author = text(
    form.author,
    MAX_PHOTO_AUTHOR,
    'The photographer’s name',
    'Enter the photographer’s name.',
  );
  const license = text(
    form.license,
    MAX_PHOTO_LICENSE,
    'The license or permission',
    'Name the photo’s license, or say who gave you permission.',
  );
  return result(errors, { ...about, author, license, licenseUrl: null });
}

const result = (errors: string[], details: PhotoDetails): PhotoFormResult =>
  errors.length ? { ok: false, errors } : { ok: true, details };

/** One line without the invisible characters that can turn the text around it. */
function oneLine(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim();
}

// Who may do what

/**
 * What happens to a new photo. It follows the edits of the same account, but a photo never counts
 * toward the trusted role, because it says little about how someone writes.
 */
export function decidePhotoStatus(
  uploader: AuthorStanding,
  moderation: ModerationConfig,
): 'published' | 'waiting' | 'refused' {
  const status = decideRevisionStatus(uploader, moderation, { needsApproval: false });
  return status === 'pending' ? 'waiting' : status;
}

/** What reviewers, moderators and admins do. */
export type PhotoAction = 'approve' | 'reject' | 'hide' | 'show' | 'delete';
/** Every change of the status. Only the uploader can do `delete-own`, whatever their role is. */
export type PhotoStep = PhotoAction | 'delete-own';

interface ActionRule {
  from: readonly PhotoStatus[];
  to: PhotoStatus;
  may: (level: TrustLevel) => boolean;
  needsReason: boolean;
}

const isModerator = (level: TrustLevel) => level === 'moderator' || level === 'admin';

const WITH_FILES = ['waiting', 'published', 'rejected', 'hidden'] as const;

const ACTIONS: Record<PhotoStep, ActionRule> = {
  approve: { from: ['waiting'], to: 'published', may: canReview, needsReason: false },
  reject: { from: ['waiting'], to: 'rejected', may: canReview, needsReason: false },
  hide: { from: ['published'], to: 'hidden', may: isModerator, needsReason: true },
  show: { from: ['hidden', 'rejected'], to: 'published', may: isModerator, needsReason: true },
  delete: { from: WITH_FILES, to: 'deleted', may: (level) => level === 'admin', needsReason: true },
  // No role allows it.
  'delete-own': { from: WITH_FILES, to: 'deleted', may: () => false, needsReason: false },
};

export const isPhotoAction = (value: string): value is PhotoAction =>
  Object.hasOwn(ACTIONS, value) && value !== 'delete-own';

/** The status after an action. */
export const statusAfter = (action: PhotoStep): PhotoStatus => ACTIONS[action].to;

/** True if the photo can change like this from the state that it is in. */
export const canFollow = (action: PhotoStep, status: PhotoStatus) =>
  ACTIONS[action].from.includes(status);

/** What the role allows. `delete-own` does not depend on it. */
export const mayDoWithPhoto = (level: TrustLevel, action: PhotoStep) => ACTIONS[action].may(level);

/** What an account with this role can do with a photo in this state. */
export function photoActions(level: TrustLevel, status: PhotoStatus): PhotoAction[] {
  return (Object.keys(ACTIONS) as PhotoAction[]).filter(
    (action) => canFollow(action, status) && mayDoWithPhoto(level, action),
  );
}

/** Moderators see every photo that still has files. Other reviewers see the ones that wait. */
export function canModeratePhotos(level: TrustLevel): boolean {
  return isModerator(level);
}

export function canSeePhotoFiles(level: TrustLevel, status: PhotoStatus): boolean {
  if (status === 'deleted') return false;
  return isModerator(level) || (status === 'waiting' && canReview(level));
}

/** Checks the reason of an action. An approval and a rejection need none. */
export function checkPhotoAction(
  action: PhotoAction,
  reasonInput: string,
): { reason: string; errors: string[] } {
  return ACTIONS[action].needsReason
    ? checkReason(reasonInput, 'moderators')
    : { reason: '', errors: [] };
}

/** A change of the status of a photo, from the audit log. */
export interface PhotoChange {
  action: PhotoStep;
  actorName: string;
  at: string;
  reason: string;
}
