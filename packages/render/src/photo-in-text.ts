import type { Photo, PhotoInText, TrustLevel } from '@local-gazetteer/core';
import { canReview, photoFilePath, photoPath, wasPublic } from '@local-gazetteer/core';
import { moderatedFile, moderatedPhotoPath, ownFile, ownPhotoPath } from './photo-pages.js';

/** Someone who is signed in, for the pages that only they see. */
export interface PhotoViewer {
  id: string;
  trustLevel: TrustLevel;
}

/**
 * What this visitor sees where a text names the photo, or undefined for nothing. Stored pages have
 * no visitor. Someone who neither sent the photo nor reviews photos gets the same answer for one
 * that was never public as for one that doesn't exist (decision 0025).
 *
 * The main photo of a page follows the same rules. Only the advice in its notes differs.
 */
export function photoInText(
  photo: Photo,
  viewer: PhotoViewer | null,
  place: 'text' | 'main' = 'text',
): PhotoInText | undefined {
  const { id, status } = photo;
  if (status === 'published')
    return { kind: 'photo', photo, file: photoFilePath, page: photoPath(id) };
  if (wasPublic(photo)) return { kind: 'removed' };
  const reviews = viewer !== null && canReview(viewer.trustLevel);
  if (!reviews && viewer?.id !== photo.uploaderId) return undefined;
  if (status === 'waiting') {
    const text = 'This photo is waiting for review. Readers can’t see it yet.';
    const page = reviews ? moderatedPhotoPath(id) : ownPhotoPath(id);
    return {
      kind: 'photo',
      photo,
      file: reviews ? moderatedFile : ownFile,
      page,
      note: reviews ? { text, link: { path: page, text: 'Review this photo' } } : { text },
    };
  }
  const advice =
    place === 'main' ? 'Choose another main photo, or none.' : 'Remove its line from the text.';
  return {
    kind: 'note',
    note: {
      text:
        status === 'rejected'
          ? `A reviewer rejected this photo, so readers don’t see it. ${advice}`
          : `This photo was deleted before readers saw it. ${advice}`,
    },
  };
}
