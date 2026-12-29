import type {
  AuthorStanding,
  CleanPhoto,
  Photo,
  PhotoDetails,
  PhotoStep,
  QueuedTarget,
} from '@local-gazetteer/core';
import {
  cleanPhoto,
  decidePhotoStatus,
  photoFileSize,
  photoWidths,
  planPhotoRender,
  routesFor,
  statusAfter,
  wasPublic,
} from '@local-gazetteer/core';
import type { PhotoOutcome } from './photo-repository.js';
import type { PublishDeps } from './publish.js';
import { renderHeld } from './publish.js';
import { FIRST_RETRY_MS } from './render-queue.js';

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
export const sizeKey = (id: string, width: number) => `${sizesPrefix(id)}${width}.webp`;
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
 * Makes the files of a photo, by width. The largest one comes from the photo, and the others from
 * that one. So the file of a stranger is decoded once, and a large one travels once.
 */
async function makeSizes(
  images: ImagesBinding,
  photo: Pick<CleanPhoto, 'bytes' | 'width' | 'height'>,
): Promise<Map<number, Uint8Array>> {
  const widths = photoWidths(photo.width).reverse();
  const sizes = new Map<number, Uint8Array>();
  let from = photo.bytes;
  for (const width of widths) {
    const size = await resize(images, from, width, photoFileSize(photo, width));
    if (!sizes.size) from = size;
    sizes.set(width, size);
  }
  return sizes;
}

interface Size {
  width: number;
  height: number;
}

/**
 * Turns the right side up, and never makes a picture larger, as the binding does by default.
 * `expected` is the size of the result.
 */
async function resize(images: ImagesBinding, bytes: Uint8Array, width: number, expected: Size) {
  let made: Uint8Array;
  try {
    const output = await images
      .input(streamOf(bytes))
      .transform({ width })
      .output({ format: 'image/webp', quality: QUALITY });
    made = new Uint8Array(await new Response(output.image()).arrayBuffer());
  } catch (cause) {
    const code = (cause as { code?: unknown } | null)?.code;
    throw new PhotoSizesError(code === ALLOWANCE_CODE ? 'allowance' : 'unreadable', { cause });
  }
  // The binding keeps a copyright notice, and it can also return a file as it was. It turns the
  // picture itself, so an orientation that is still there would turn it a second time.
  const clean = cleanPhoto(made, { keepsOrientation: false });
  if (!clean.ok || clean.photo.type !== 'image/webp')
    throw new PhotoSizesError('unreadable', { cause: 'The binding returned no WebP picture' });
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

async function putSizes(bucket: R2Bucket, id: string, sizes: ReadonlyMap<number, Uint8Array>) {
  for (const [width, bytes] of sizes)
    await bucket.put(sizeKey(id, width), bytes, { httpMetadata: { contentType: 'image/webp' } });
}

/** Removes every file of a photo, or, with `keep`, only the sizes that are not in that list. */
async function removeFiles(bucket: R2Bucket, id: string, keep?: readonly number[]): Promise<void> {
  const kept = new Set(keep?.map((width) => sizeKey(id, width)));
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

/** The pages that a change of the photo makes stale, held for the request that makes the change. */
function rendersFor(deps: PublishDeps, id: string) {
  const routes = routesFor(deps.config);
  const targets = planPhotoRender(id).map((target): QueuedTarget => ({
    key: routes.targetKey(target),
    target,
  }));
  return { targets, heldUntil: deps.now().getTime() + FIRST_RETRY_MS };
}

const NO_RENDERS = { targets: [], heldUntil: 0 };

/** The id of a new photo: 128 random bits. */
export function newPhotoId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type StoreOutcome =
  /** `waiting` has the storage keys of the pages that follow later. */
  | { ok: true; id: string; status: 'waiting' | 'published'; waiting: string[] }
  /** The account is suspended. */
  | { ok: false };

/**
 * Stores a photo: first a note for the scheduled job, then the files, then the row. If this stops
 * halfway, there are files that nobody can see, and the job removes them an hour later. Throws
 * `PhotoSizesError` if the binding cannot read the photo.
 */
export async function storePhoto(
  deps: PhotoStoreDeps,
  images: ImagesBinding,
  photo: CleanPhoto,
  details: PhotoDetails,
  uploader: { id: string } & AuthorStanding,
): Promise<StoreOutcome> {
  const wanted = decidePhotoStatus(uploader, deps.config.moderation);
  if (wanted === 'refused') return { ok: false };
  const sizes = await makeSizes(images, photo);
  const id = newPhotoId();
  await deps.photos.expectFiles(id, deps.now());
  try {
    await putSizes(deps.bucket, id, sizes);
    await deps.bucket.put(originalKey(id), photo.bytes, {
      httpMetadata: { contentType: photo.type },
    });
    const renders = rendersFor(deps, id);
    const insert = (status: 'waiting' | 'published') =>
      deps.photos.insert(
        {
          id,
          details,
          file: {
            type: photo.type,
            width: photo.width,
            height: photo.height,
            size: photo.bytes.length,
          },
          widths: [...sizes.keys()].sort((a, b) => a - b),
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
    const waiting =
      status === 'published' ? await renderHeld(deps, stored.version, renders.targets) : [];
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
 * the transaction on, and the purge removes the copies at the edge. `waiting` is not empty if that
 * failed, and the render queue tries again.
 */
export async function changePhoto(
  deps: PhotoStoreDeps,
  photo: Photo,
  action: PhotoStep,
  by: { actorId: string; reason: string; region: string | null },
): Promise<(PhotoOutcome & { status: 'changed'; waiting: string[] }) | PhotoOutcome> {
  const isShown = wasPublic(photo) || statusAfter(action) === 'published';
  const renders = isShown ? rendersFor(deps, photo.id) : NO_RENDERS;
  const outcome = await deps.photos.change(
    photo,
    action,
    { ...by, now: deps.now(), newId: deps.newId },
    deps.queue,
    renders,
  );
  if (outcome.status !== 'changed') return outcome;
  const waiting = isShown ? await renderHeld(deps, outcome.version, renders.targets) : [];
  if (statusAfter(action) === 'deleted') await tryToRemoveFiles(deps.bucket, photo.id);
  return { ...outcome, waiting };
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
  const widths = [...sizes.keys()].sort((a, b) => a - b);

  // From here on, the job leaves the files alone for an hour.
  const claim = await photos.claimFiles(id, deps.now());
  if (!claim) {
    if (!isStored(await photos.find(id))) return false;
    throw new Error(`Something else changes the files of the photo ${id}`);
  }
  await putSizes(bucket, id, sizes);
  photo = await photos.find(id);
  while (photo && isStored(photo)) {
    const renders = wasPublic(photo) ? rendersFor(deps, id) : NO_RENDERS;
    const version = await photos.setWidths(photo, claim, widths, deps.queue, renders);
    if (version !== null) {
      // The page still names the old files if this fails, and they redirect.
      if (renders.targets.length) await renderHeld(deps, version, renders.targets);
      if (await tryToRemoveFiles(bucket, id, widths)) await photos.finishCleanup(claim);
      return true;
    }
    const now = await photos.find(id);
    if (now?.version === photo.version) {
      // The job took the photo in the meantime, and it may have removed some of the new files. It
      // also has to look for those that came after it.
      await photos.expectFiles(id, deps.now());
      throw new Error(`Making the sizes of the photo ${id} took too long`);
    }
    // Someone decided about the photo, so it can have a page now that names the sizes.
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
