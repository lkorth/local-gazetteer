import { checkReason } from './accounts.js';
import type { ModerationConfig, SiteConfig } from './config.js';
import { oneLine } from './one-line.js';
import type { PhotoProblem } from './photo-file.js';
import type { AuthorStanding } from './moderation.js';
import { canReview, decideRevisionStatus } from './moderation.js';
import type { TrustLevel } from './page.js';
import type { PhotoCorrectionStep } from './photo-corrections.js';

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
  /** The forms set it only for the license of the site. A script can give one for any license. */
  licenseUrl: string | null;
  /** The web address of the original. Only for a photo that someone else made. */
  sourceUrl: string | null;
}

export type PhotoDetail = keyof PhotoDetails;
export const PHOTO_DETAILS = [
  'description',
  'caption',
  'author',
  'license',
  'licenseUrl',
  'sourceUrl',
] as const satisfies readonly PhotoDetail[];

export interface Photo extends PhotoDetails {
  id: string;
  uploaderId: string;
  uploaderName: string;
  width: number;
  height: number;
  /** The widths, from `PHOTO_WIDTHS`, that have a file. */
  widths: readonly number[];
  status: PhotoStatus;
  /** Higher after every change of the status or the details, so an old form is noticed. */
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

/** Whom the photo names as its maker: a person, or for example a company that made a map. */
export const photoMaker = (photo: Pick<Photo, 'author' | 'uploaderName'>) =>
  photo.author ?? photo.uploaderName;

/** The credit. What someone else made can be a map or an engraving, so only an own photo is one. */
export const photoCredit = (photo: Pick<Photo, 'author' | 'uploaderName'>) =>
  `${photo.author === null ? 'Photo by' : 'By'} ${photoMaker(photo)}`;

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
/** For the web address of an original or of a license. */
export const MAX_PHOTO_URL = 2000;

/** What the form for a new photo holds, apart from the file. */
export interface PhotoFormFields {
  description: string;
  caption: string;
  /** `own` or `other`, or anything else before a choice. */
  maker: string;
  author: string;
  license: string;
  sourceUrl: string;
}

export const EMPTY_PHOTO_FORM: PhotoFormFields = {
  description: '',
  caption: '',
  maker: '',
  author: '',
  license: '',
  sourceUrl: '',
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
  const { description, caption, maker, author, license, sourceUrl } = form;
  const about = { description, caption, licenseUrl: null };
  if (maker === 'other') return checkPhotoDetails({ ...about, author, license, sourceUrl });
  // The other fields matter only after that choice.
  const own = checkPhotoDetails({ ...about, author: null, license: null, sourceUrl: null });
  if (maker !== 'own')
    return { ok: false, errors: [...(own.ok ? [] : own.errors), 'Say who made the photo.'] };
  if (!own.ok) return own;
  return {
    ok: true,
    details: {
      ...own.details,
      license: siteLicense?.name ?? null,
      licenseUrl: siteLicense?.url ?? null,
    },
  };
}

/**
 * The rules for the details of every photo. The form, `storePhoto` and corrections all go through
 * this. The result has each text as one line.
 */
export function checkPhotoDetails(details: PhotoDetails): PhotoFormResult {
  const errors: string[] = [];
  const text = (value: string | null, max: number, name: string, missing?: string) => {
    const line = oneLine(value ?? '');
    if (!line && missing) errors.push(missing);
    if (line.length > max) errors.push(`${name} must be ${max} characters or fewer.`);
    return line;
  };
  const isOwn = details.author === null;
  const description = text(
    details.description,
    MAX_PHOTO_DESCRIPTION,
    'The description',
    'Describe the photo for people who can’t see it.',
  );
  const caption = text(details.caption, MAX_PHOTO_CAPTION, 'The caption');
  const author = isOwn
    ? null
    : text(details.author, MAX_PHOTO_AUTHOR, 'The maker’s name', 'Enter the maker’s name.');
  const license = text(
    details.license,
    MAX_PHOTO_LICENSE,
    'The license or permission',
    isOwn ? undefined : 'Name the photo’s license, or say who gave you permission.',
  );
  const licenseUrl = checkWebAddress(details.licenseUrl, 'the license');
  if (!licenseUrl.ok) errors.push(licenseUrl.error);
  else if (licenseUrl.url && !license)
    errors.push('Name the license that the web address belongs to.');
  const source = checkWebAddress(details.sourceUrl, 'the original');
  if (!source.ok) errors.push(source.error);
  else if (source.url && isOwn)
    errors.push('Only a photo by someone else can have the web address of an original.');
  if (errors.length || !licenseUrl.ok || !source.ok) return { ok: false, errors };
  return {
    ok: true,
    details: {
      description,
      caption,
      author,
      license: license || null,
      licenseUrl: licenseUrl.url,
      sourceUrl: source.url,
    },
  };
}

/** Characters that nobody sees: spaces, controls and marks such as a joiner without a width. */
const UNSEEN = /[\p{C}\p{Z}]/u;

/**
 * The full address of a page on the web, written as browsers write it, or null for an empty one.
 * The site links to it, so it takes no other scheme, and nothing that hides where the link goes.
 * `new URL` drops line breaks and tabs, so this looks for them first.
 */
function checkWebAddress(
  value: string | null,
  what: string,
): { ok: true; url: string | null } | { ok: false; error: string } {
  const refuse = (error: string) => ({ ok: false, error }) as const;
  const line = oneLine(value ?? '');
  if (!line) return { ok: true, url: null };
  const tooLong = `The web address of ${what} must be ${MAX_PHOTO_URL} characters or fewer.`;
  if (line.length > MAX_PHOTO_URL) return refuse(tooLong);
  const isFull = /^https?:\/\/[^/\\]/i.test(line) && !UNSEEN.test(line) && URL.canParse(line);
  const url = isFull ? new URL(line) : null;
  if (!url || !isHostOnWeb(url.hostname))
    return refuse(`Enter the full web address of ${what}, starting with https:// or http://.`);
  const { username, password, href } = url;
  if (username || password)
    return refuse(`The web address of ${what} can’t have a user name or password in it.`);
  // Letters outside of ASCII take more room now.
  return href.length > MAX_PHOTO_URL ? refuse(tooLong) : { ok: true, url: href };
}

/** False for a name that no site on the web has: one without a dot, or with nothing around a dot. */
function isHostOnWeb(hostname: string): boolean {
  const labels = hostname.split('.');
  return hostname.startsWith('[') || (labels.length > 1 && !labels.includes(''));
}

export type PhotoCorrection =
  /** `changed` has the details that are different now. */
  { ok: true; details: PhotoDetails; changed: PhotoDetail[] } | { ok: false; errors: string[] };

/**
 * The details of a stored photo after a correction. Only those in `changes` can change, and all of
 * them together have to pass the checks of an upload.
 */
export function checkPhotoCorrection(
  photo: PhotoDetails,
  changes: Partial<PhotoDetails>,
): PhotoCorrection {
  const { description, caption, author, license, licenseUrl, sourceUrl } = photo;
  const before = { description, caption, author, license, licenseUrl, sourceUrl };
  const withNew = (names: readonly PhotoDetail[], from: Partial<PhotoDetails>): PhotoDetails => ({
    ...before,
    ...Object.fromEntries(names.map((name) => [name, from[name]])),
  });
  const given = PHOTO_DETAILS.filter((name) => changes[name] !== undefined);
  const checked = checkPhotoDetails(withNew(given, changes));
  if (!checked.ok) return checked;
  const changed = given.filter((name) => checked.details[name] !== before[name]);
  // The license of an own photo is the one that the uploader gave to their own work.
  if (changed.includes('author') && author === null && !given.includes('license'))
    return {
      ok: false,
      errors: [
        'Give the license of the photo too, or who gave permission, because someone else made it.',
      ],
    };
  // Without this, the name of the new license would lead to the old one.
  if (changed.includes('license') && licenseUrl && !given.includes('licenseUrl'))
    return {
      ok: false,
      errors: ['Give the web address of the new license too, or null if it has none.'],
    };
  return { ok: true, details: withNew(changed, checked.details), changed };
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

/**
 * Moderators see every photo that still has files, and can correct its details. Other reviewers see
 * the ones that wait.
 */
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

/** A change of the status or the details of a photo, from the audit log. */
export type PhotoChange = { actorName: string; at: string } & (
  | { action: PhotoStep; reason: string }
  | {
      action: PhotoCorrectionStep;
      /** The log names the details, and never what they say. */
      fields: readonly PhotoDetail[];
      /** Who sent the correction, if someone else decided about it. */
      proposerName: string | null;
      /** Only a rejection can have one. */
      reason: string;
    }
);
