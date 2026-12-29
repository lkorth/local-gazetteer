import type { GazetteerConfig, Photo, PhotoInText } from '@local-gazetteer/core';
import { photosNamedIn, renderPhotos, splitFrontmatter } from '@local-gazetteer/core';
import type { PhotoViewer } from '@local-gazetteer/render';
import { photoInText } from '@local-gazetteer/render';
import type { D1PhotoRepository } from './photo-repository.js';

/** What a renderer asks for each photo that a text names. */
export type PhotoLookup = (id: string) => PhotoInText | undefined;

/** The photos of `list` as `viewer` sees them in a text. Null is every reader. */
export function photoLookup(list: readonly Photo[], viewer: PhotoViewer | null): PhotoLookup {
  const byId = new Map(list.map((photo) => [photo.id, photo]));
  return (id) => {
    const photo = byId.get(id);
    return photo && photoInText(photo, viewer);
  };
}

/** The same for the ids that a text names, with one query for all of them. */
export async function lookUpPhotos(
  photos: D1PhotoRepository,
  ids: readonly string[],
  viewer: PhotoViewer | null,
): Promise<PhotoLookup> {
  return photoLookup(ids.length ? await photos.findMany(ids) : [], viewer);
}

/**
 * The photos that the source of a revision names, as HTML, for the pages that show only the source.
 * `before` leaves out the photos that this other source names too.
 */
export async function photosOfSource(
  photos: D1PhotoRepository,
  { site }: GazetteerConfig,
  source: string,
  viewer: PhotoViewer | null,
  before = '',
): Promise<string> {
  const named = (text: string) => photosNamedIn(splitFrontmatter(text)?.body ?? text, site.origin);
  const ids = named(source);
  if (!ids.length) return '';
  const known = new Set(named(before));
  const shown = ids.filter((id) => !known.has(id));
  const photo = await lookUpPhotos(photos, shown, viewer);
  return renderPhotos(shown, { siteOrigin: site.origin, photo });
}
