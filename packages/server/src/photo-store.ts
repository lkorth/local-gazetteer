import type {
  AuthorStanding,
  CleanPhoto,
  Photo,
  PhotoDetail,
  PhotoDetails,
  PhotoFile,
  PhotoStep,
  QueuedTarget,
} from '@local-gazetteer/core';
import {
  PHOTO_FORMATS,
  PHOTO_JPEG_WIDTH,
  checkPhotoDetails,
  cleanPhoto,
  decidePhotoStatus,
  photoFileName,
  photoFileSize,
  photoFilesFor,
  photoWidths,
  planPhotoRender,
  routesFor,
  statusAfter,
  wasPublic,
} from '@local-gazetteer/core';
import type { CorrectionAuthority, PhotoOutcome, PhotoRenders } from './photo-repository.js';
import type { PublishDeps } from './publish.js';
import { RENDERS_PER_REQUEST, photoFileTags, purge, renderHeld } from './publish.js';
import { randomId } from './random-id.js';
import { FIRST_RETRY_MS, withFreshPlan } from './render-queue.js';

/**
 * Where the files of a photo are in R2, and everything that writes or removes them (decision 0024).
 *
 * The database says which photos exist and who may see them. A file without a row there is never
 * served, so files are written before the row and removed after it changed.
 */

/** The sizes. The routes for photos serve them after a look at the database. */
const SIZES_PREFIX = 'media/';
/** The originals, without their metadata. No route serves anything from here. */
const ORIGINALS_PREFIX = 'media-originals/';

const sizesPrefix = (id: string) => `${SIZES_PREFIX}${id}/`;
const sizeKey = (id: string, file: PhotoFile) => `${sizesPrefix(id)}${photoFileName(file)}`;
export const originalKey = (id: string) => `${ORIGINALS_PREFIX}${id}`;

/**
 * For small files. The version of the binding that runs locally ignores it. Photos look good with
 * less than the default of 85, and the sizes are only for screens.
 */
const QUALITY = 75;

/** Photos that one run of the scheduled job looks at. */
const CLEANUPS_PER_RUN = 50;

export interface PhotoStoreDeps extends PublishDeps {
  bucket: R2Bucket;
}

/** The binding could not make the sizes. */
export class PhotoSizesError extends Error {
  constructor(
    /** `allowance`: the account used up its transformations of this month. */
    readonly reason: 'unreadable' | 'allowance',
    options?: ErrorOptions,
  ) {
    super(`The sizes of a photo could not be made: ${reason}`, options);
    this.name = 'PhotoSizesError';
  }
}

/** The error code of the binding for a Free plan that used up its month. */
const ALLOWANCE_CODE = 9422;

/**
 * Makes the files of a photo. The largest one comes from the photo, and the others from that one. So
 * the file of a stranger is decoded once, and a large one travels once.
 */
async function makeSizes(
  images: ImagesBinding,
  photo: Pick<CleanPhoto, 'bytes' | 'width' | 'height'>,
): Promise<MadeFile[]> {
  const webp = photoWidths(photo.width).map((width): PhotoFile => ({ width, format: 'webp' }));
  const made: MadeFile[] = [];
  for (const file of [...webp.reverse(), JPEG_FILE]) {
    const from = made[0]?.bytes ?? photo.bytes;
    made.push({
      ...file,
      bytes: await resize(images, from, file, photoFileSize(photo, file.width)),
    });
  }
  return made;
}

const JPEG_FILE: PhotoFile = { width: PHOTO_JPEG_WIDTH, format: 'jpg' };

interface MadeFile extends PhotoFile {
  bytes: Uint8Array;
}

/** The widths of the WebP files, which the row of the photo has. Every photo has the JPEG file. */
const widthsOf = (files: readonly PhotoFile[]) =>
  files
    .filter(({ format }) => format === 'webp')
    .map(({ width }) => width)
    .sort((a, b) => a - b);

interface Size {
  width: number;
  height: number;
}

/**
 * Turns the right side up, and never makes a picture larger, as the binding does by default.
 * `expected` is the size of the result.
 */
async function resize(
  images: ImagesBinding,
  bytes: Uint8Array,
  { width, format }: PhotoFile,
  expected: Size,
) {
  const type = PHOTO_FORMATS[format];
  let made: Uint8Array;
  try {
    const output = await images
      .input(streamOf(bytes))
      // JPEG has no transparency, and without a color the binding could make it black.
      .transform(format === 'jpg' ? { width, background: '#ffffff' } : { width })
      .output({ format: type, quality: QUALITY });
    made = new Uint8Array(await new Response(output.image()).arrayBuffer());
  } catch (cause) {
    const code = (cause as { code?: unknown } | null)?.code;
    throw new PhotoSizesError(code === ALLOWANCE_CODE ? 'allowance' : 'unreadable', { cause });
  }
  // The binding keeps a copyright notice, and it can also return a file as it was. It turns the
  // picture itself, so an orientation that is still there would turn it a second time.
  const clean = cleanPhoto(made, { keepsOrientation: false });
  if (!clean.ok || clean.photo.type !== type)
    throw new PhotoSizesError('unreadable', { cause: `The binding returned no ${type} picture` });
  if (isOnItsSide(clean.photo, expected))
    throw new PhotoSizesError('unreadable', { cause: 'The binding did not turn the picture' });
  return clean.photo.bytes;
}

/** True if the sides of a picture fit better the other way round. */
function isOnItsSide(made: Size, expected: Size): boolean {
  const [is, should] = [made, expected].map(({ width, height }) => Math.log(width / height));
  return Math.abs((is ?? 0) - (should ?? 0)) > Math.abs((is ?? 0) + (should ?? 0)) + 0.01;
}

/** A stream without a second copy of the bytes. */
function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function putSizes(bucket: R2Bucket, id: string, sizes: readonly MadeFile[]) {
  for (const { bytes, ...file } of sizes)
    await bucket.put(sizeKey(id, file), bytes, {
      httpMetadata: { contentType: PHOTO_FORMATS[file.format] },
    });
}

/**
 * The file that someone asked for, or the best one in its place. Null if there is none. The caller
 * has to look first if the person may see the photo.
 */
export async function findPhotoFile(
  bucket: R2Bucket,
  { id, widths }: Pick<Photo, 'id' | 'widths'>,
  asked: PhotoFile,
): Promise<{ file: PhotoFile; object: R2ObjectBody } | null> {
  for (const file of photoFilesFor(widths, asked)) {
    const object = await readPhotoFile(bucket, id, file);
    if (object) return { file, object };
  }
  return null;
}

/** One file of a photo, or null if it is not there. The caller has to look first, as above. */
export const readPhotoFile = (bucket: R2Bucket, id: string, file: PhotoFile) =>
  bucket.get(sizeKey(id, file));

/** The version of a file, or null if it is gone. */
export const photoFileEtag = async (bucket: R2Bucket, id: string, file: PhotoFile) =>
  (await bucket.head(sizeKey(id, file)))?.httpEtag ?? null;

/**
 * Removes every file of a photo. With `keep`, the original, the JPEG file and the WebP files with
 * these widths stay.
 */
async function removeFiles(bucket: R2Bucket, id: string, keep?: readonly number[]): Promise<void> {
  const files = keep && [...keep.map((width): PhotoFile => ({ width, format: 'webp' })), JPEG_FILE];
  const kept = new Set(files?.map((file) => sizeKey(id, file)));
  // One photo has a few files, so they are all in the first part of the list.
  const { objects } = await bucket.list({ prefix: sizesPrefix(id) });
  const keys = objects.map((object) => object.key).filter((key) => !kept.has(key));
  if (!keep) keys.push(originalKey(id));
  if (keys.length) await bucket.delete(keys);
}

/** True while R2 still has a file of the photo. */
export async function hasFiles(bucket: R2Bucket, id: string): Promise<boolean> {
  const [sizes, original] = await Promise.all([
    bucket.list({ prefix: sizesPrefix(id), limit: 1 }),
    bucket.head(originalKey(id)),
  ]);
  return sizes.objects.length > 0 || original !== null;
}

/** A failure here is only logged, because the scheduled job removes the files later. */
async function tryToRemoveFiles(
  bucket: R2Bucket,
  id: string,
  keep?: readonly number[],
): Promise<boolean> {
  try {
    await removeFiles(bucket, id, keep);
    return true;
  } catch (error) {
    console.error(`removing files of the photo ${id} failed`, error);
    return false;
  }
}

/**
 * The pages that a change of the photo makes stale: its own and every page that shows it. Without
 * `isShown`, readers never saw the photo and don't see it after the change, so there are none. That
 * holds whatever else changes on the site, and the version of the photo covers its own changes.
 *
 * The request renders the first pages itself. With `later`, it leaves all of them to the queue.
 */
export async function rendersFor(
  deps: PublishDeps,
  id: string,
  isShown: boolean,
  render: 'now' | 'later' = 'now',
): Promise<PhotoRenders> {
  if (!isShown) return { plannedAt: null, targets: [], heldUntil: 0, later: [] };
  const routes = routesFor(deps.config);
  // The version comes first: a page that gets the photo after this makes the plan stale.
  const plannedAt = await deps.repo.siteVersion();
  const pages = await deps.photos.pagesWith(id);
  const planned = planPhotoRender(
    routes,
    id,
    pages.map((page) => page.slug),
  ).map((target): QueuedTarget => ({ key: routes.targetKey(target), target }));
  const held = render === 'now' ? RENDERS_PER_REQUEST : 0;
  return {
    plannedAt,
    targets: planned.slice(0, held),
    heldUntil: deps.now().getTime() + FIRST_RETRY_MS,
    later: planned.slice(held),
  };
}

/** Renders what the request holds. Returns the storage keys of the pages that follow later. */
async function renderNow(deps: PublishDeps, version: number, renders: PhotoRenders) {
  const waiting = renders.targets.length ? await renderHeld(deps, version, renders.targets) : [];
  return [...waiting, ...renders.later.map((target) => target.key)];
}

/** The source can be left out, because scripts from before it existed don't have it. */
export type NewPhotoDetails = Omit<PhotoDetails, 'sourceUrl'> &
  Partial<Pick<PhotoDetails, 'sourceUrl'>>;

export type StoreOutcome =
  /** `waiting` has the storage keys of the pages that follow later. */
  | { ok: true; id: string; status: 'waiting' | 'published'; waiting: string[] }
  /** The account is suspended. */
  | { ok: false };

/**
 * Stores a photo: first a note for the scheduled job, then the files, then the row. If this stops
 * halfway, there are files that nobody can see, and the job removes them an hour later. Throws
 * `PhotoSizesError` if the binding cannot read the photo. If the details break a rule of the upload,
 * it throws another error before it makes or stores anything.
 */
export async function storePhoto(
  deps: PhotoStoreDeps,
  images: ImagesBinding,
  photo: CleanPhoto,
  details: NewPhotoDetails,
  uploader: { id: string } & AuthorStanding,
  /** The seed chooses the ids, because its pages name them. */
  id = randomId(),
): Promise<StoreOutcome> {
  const checked = checkPhotoDetails({ ...details, sourceUrl: details.sourceUrl ?? null });
  if (!checked.ok) throw new Error(`The photo can’t be stored: ${checked.errors.join(' ')}`);
  const wanted = decidePhotoStatus(uploader, deps.config.moderation);
  if (wanted === 'refused') return { ok: false };
  const sizes = await makeSizes(images, photo);
  await deps.photos.expectFiles(id, deps.now());
  try {
    await putSizes(deps.bucket, id, sizes);
    await deps.bucket.put(originalKey(id), photo.bytes, {
      httpMetadata: { contentType: photo.type },
    });
    // No page can show the photo yet, so this plan cannot get stale.
    const renders = await rendersFor(deps, id, wanted === 'published');
    const insert = (status: 'waiting' | 'published') =>
      deps.photos.insert(
        {
          id,
          details: checked.details,
          file: {
            type: photo.type,
            width: photo.width,
            height: photo.height,
            size: photo.bytes.length,
          },
          widths: widthsOf(sizes),
          uploaderId: uploader.id,
          trustLevel: uploader.trustLevel,
          status,
          now: deps.now(),
        },
        deps.queue,
        renders,
      );
    let status = wanted;
    let stored = await insert(status);
    // The account has another role by now, so someone looks at the photo first.
    if (stored.status === 'refused' && status === 'published') {
      status = 'waiting';
      stored = await insert(status);
    }
    if (stored.status === 'expired') throw new Error('The upload took too long');
    if (stored.status === 'refused') {
      await tryToRemoveFiles(deps.bucket, id);
      return { ok: false };
    }
    const waiting = status === 'published' ? await renderNow(deps, stored.version, renders) : [];
    return { ok: true, id, status, waiting };
  } catch (error) {
    // The row can exist although the answer of the database got lost. Then the files stay.
    const isStored = await deps.photos.find(id).catch(() => true);
    if (!isStored) await tryToRemoveFiles(deps.bucket, id);
    throw error;
  }
}

/**
 * Does what someone decided about a photo. A photo that is hidden or deleted has no address from
 * the transaction on. Its files go before any page renders, because a request can stop halfway.
 * `waiting` is not empty if a page or its purge failed, or if a great many pages show the photo, and
 * the render queue does the rest. It purges the files again with the page of the photo. Throws
 * `StalePlanError` if other changes kept coming in between.
 */
export async function changePhoto(
  deps: PhotoStoreDeps,
  photo: Photo,
  action: PhotoStep,
  by: { actorId: string; reason: string; region: string | null },
): Promise<(PhotoOutcome & { status: 'changed'; waiting: string[] }) | PhotoOutcome> {
  const isShown = wasPublic(photo) || statusAfter(action) === 'published';
  const { outcome, renders } = await withFreshPlan(async () => {
    const renders = await rendersFor(deps, photo.id, isShown);
    const outcome = await deps.photos.change(
      photo,
      action,
      { ...by, now: deps.now(), newId: deps.newId },
      deps.queue,
      renders,
    );
    return { outcome, renders };
  });
  if (outcome.status !== 'changed') return outcome;
  if (statusAfter(action) !== 'published' && isShown) await purge(deps, photoFileTags(photo.id));
  if (statusAfter(action) === 'deleted') await tryToRemoveFiles(deps.bucket, photo.id);
  return { ...outcome, waiting: await renderNow(deps, outcome.version, renders) };
}

/**
 * Stores other details of a photo and renders its pages, for a correction or for the approval of one
 * that waited. `waiting` and `StalePlanError` are as in `changePhoto`.
 */
export async function changePhotoDetails(
  deps: PublishDeps,
  photo: Pick<Photo, 'id' | 'version' | 'status'>,
  correction: { details: PhotoDetails; changed: readonly PhotoDetail[] },
  by: { actorId: string; region: string | null },
  authority: CorrectionAuthority,
): Promise<(PhotoOutcome & { status: 'changed'; waiting: string[] }) | PhotoOutcome> {
  const { outcome, renders } = await withFreshPlan(async () => {
    // The page of a hidden photo says nothing about it, and neither do the pages that use it.
    const renders = await rendersFor(deps, photo.id, photo.status === 'published');
    const outcome = await deps.photos.correct(
      photo,
      correction,
      { ...by, now: deps.now(), newId: deps.newId },
      deps.queue,
      renders,
      authority,
    );
    return { outcome, renders };
  });
  if (outcome.status !== 'changed') return outcome;
  return { ...outcome, waiting: await renderNow(deps, outcome.version, renders) };
}

/**
 * Makes the sizes of a photo again from its original, after `PHOTO_WIDTHS` or the quality changed.
 * For a script or a job. False if the photo is gone. Throws if something else is busy with the
 * files of the photo. The scheduled job then ends that, and this works again after some hours.
 *
 * Readers always get a picture: the new files are there before a page names them, and the old ones
 * go after no page does. A page from before, which a browser or the edge still has, asks for a
 * width that left the list, and the route sends it to the next one.
 */
export async function remakePhotoSizes(
  deps: PhotoStoreDeps,
  images: ImagesBinding,
  id: string,
): Promise<boolean> {
  const { photos, bucket } = deps;
  const isStored = (photo: Photo | null) => photo !== null && photo.status !== 'deleted';
  let photo = await photos.find(id);
  if (!photo || !isStored(photo)) return false;
  const original = await bucket.get(originalKey(id));
  if (!original) throw new Error(`The photo ${id} has no original`);
  const bytes = new Uint8Array(await original.arrayBuffer());
  const { width, height } = photo;
  const sizes = await makeSizes(images, { bytes, width, height });
  const widths = widthsOf(sizes);

  // From here on, the job leaves the files alone for an hour.
  const claim = await photos.claimFiles(id, deps.now());
  if (!claim) {
    if (!isStored(await photos.find(id))) return false;
    throw new Error(`Something else changes the files of the photo ${id}`);
  }
  await putSizes(bucket, id, sizes);
  photo = await photos.find(id);
  while (photo && isStored(photo)) {
    const from = photo;
    const { version, renders } = await withFreshPlan(async () => {
      const renders = await rendersFor(deps, id, wasPublic(from));
      const version = await photos.setWidths(from, claim, widths, deps.queue, renders);
      return { version, renders };
    });
    if (version !== null) {
      // The pages still name the old files if this fails, and they redirect.
      await renderNow(deps, version, renders);
      if (await tryToRemoveFiles(bucket, id, widths)) await photos.finishCleanup(claim);
      return true;
    }
    const now = await photos.find(id);
    if (now?.version === from.version) {
      // The job took the photo in the meantime, and it may have removed some of the new files. It
      // also has to look for those that came after it.
      await photos.expectFiles(id, deps.now());
      throw new Error(`Making the sizes of the photo ${id} took too long`);
    }
    // Someone changed the photo meanwhile, so it can have a page now that names the sizes.
    photo = now;
  }
  // The photo was deleted meanwhile, and the new files came after that.
  await tryToRemoveFiles(bucket, id);
  return false;
}

/**
 * Removes files that no photo needs: those of uploads that stopped halfway, of deleted photos, and
 * of sizes that were replaced. The scheduled job runs it. Returns how many photos failed.
 */
export async function cleanUpPhotos(
  deps: Pick<PhotoStoreDeps, 'photos' | 'bucket' | 'now'>,
): Promise<number> {
  let failed = 0;
  for (const cleanup of await deps.photos.takeCleanups(CLEANUPS_PER_RUN, deps.now())) {
    const { photoId } = cleanup;
    try {
      const photo = await deps.photos.find(photoId);
      const isKept = photo && photo.status !== 'deleted';
      await removeFiles(deps.bucket, photoId, isKept ? photo.widths : undefined);
      await deps.photos.finishCleanup(cleanup);
    } catch (error) {
      failed++;
      console.error(`cleaning up the photo ${photoId} failed`, error);
    }
  }
  return failed;
}
