import type { PhotoDetail, PhotoDetails } from '@local-gazetteer/core';
import { StalePlanError, canModeratePhotos, checkPhotoCorrection } from '@local-gazetteer/core';
import { D1AccountRepository } from './accounts.js';
import { rendersFor } from './photo-store.js';
import type { PublishDeps } from './publish.js';

/** How often a correction starts again because the site or the photo changed meanwhile. */
const TRIES = 20;

export interface PhotoCorrectionResult {
  /** The details that are different now. Empty if the photo had all of these values already. */
  changed: PhotoDetail[];
}

/**
 * Corrects what the site says about a stored photo (decision 0024). For a script of an instance.
 * Only the details in `changes` change, and null takes one away. The description that the text of
 * a page gives to the photo belongs to that page and stays.
 *
 * Throws, and writes nothing, if the photo would break a rule of the upload, if it's deleted or
 * doesn't exist, or if the account is no active moderator or admin. `system` counts as an admin.
 *
 * It can run again with the same values and then does nothing. If someone changes the photo at the
 * same moment, it looks at the photo again, so both changes stay. The pages are queued in the same
 * transaction and not rendered here, for the reasons that `importQuestions` gives. The scheduled
 * job renders them.
 */
export async function correctPhoto(
  db: D1Database,
  deps: PublishDeps,
  input: { id: string; changes: Partial<PhotoDetails>; actorId: string },
): Promise<PhotoCorrectionResult> {
  const { id, changes, actorId } = input;
  for (let tries = 0; tries < TRIES; tries++) {
    await requireModerator(db, actorId);
    const photo = await deps.photos.find(id);
    if (!photo) throw new Error(`There is no photo "${id}".`);
    if (photo.status === 'deleted')
      throw new Error(`The photo "${id}" is deleted, so nothing about it can change.`);
    const checked = checkPhotoCorrection(photo, changes);
    if (!checked.ok)
      throw new Error(
        `The photo "${id}" can’t be corrected like this:\n${checked.errors.map((error) => `- ${error}`).join('\n')}`,
      );
    const { details, changed } = checked;
    if (!changed.length) return { changed };
    // The page of a hidden photo says nothing about it, and neither do the pages that use it.
    const renders = await rendersFor(deps, id, photo.status === 'published', 'later');
    const by = { actorId, region: null, now: deps.now(), newId: deps.newId };
    try {
      const outcome = await deps.photos.correct(
        photo,
        { details, changed },
        by,
        deps.queue,
        renders,
      );
      if (outcome.status === 'changed') return { changed };
    } catch (error) {
      if (!(error instanceof StalePlanError)) throw error;
    }
    // The photo, the account or the site changed, so the next round looks at all of them again.
  }
  throw new Error(
    `Other changes kept coming in between, so the photo "${id}" isn’t corrected. Try again.`,
  );
}

async function requireModerator(db: D1Database, id: string): Promise<void> {
  const account = await new D1AccountRepository(db).find(id);
  if (!account) throw new Error(`There is no account "${id}" to correct photos with.`);
  if (account.status !== 'active' || !canModeratePhotos(account.trustLevel))
    throw new Error(
      `The account "${id}" can’t correct photos. Choose an active moderator or admin, or "system".`,
    );
}
