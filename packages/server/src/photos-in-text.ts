import type { GazetteerConfig, PageFormFields, Photo, PhotoInText } from '@local-gazetteer/core';
import {
  mainPhotoOf,
  photoIdInPath,
  photosNamedIn,
  renderPhotos,
  splitFrontmatter,
} from '@local-gazetteer/core';
import type { PhotoChoice, PhotoViewer, RevisionPhotos } from '@local-gazetteer/render';
import { photoInText } from '@local-gazetteer/render';
import type { D1PhotoRepository } from './photo-repository.js';

/** Longest text to look for photos in. Older pages can have more than `MAX_SOURCE_BYTES`. */
const LONGEST_TEXT = 200_000;

/** What a renderer asks for each photo that a page names. */
export type PhotoLookup = (id: string, place?: 'text' | 'main') => PhotoInText | undefined;

/** The photos of `list` as `viewer` sees them in a text. Null is every reader. */
export function photoLookup(list: readonly Photo[], viewer: PhotoViewer | null): PhotoLookup {
  const byId = new Map(list.map((photo) => [photo.id, photo]));
  return (id, place) => {
    const photo = byId.get(id);
    return photo && photoInText(photo, viewer, place);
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
 * The photos that the source of a revision names, for the pages that show only the source. `before`
 * leaves out the photos that this other source has too, but a new choice of the main photo counts.
 */
export async function photosOfSource(
  photos: D1PhotoRepository,
  { site }: GazetteerConfig,
  source: string,
  viewer: PhotoViewer | null,
  before = '',
): Promise<RevisionPhotos> {
  // Most texts have no photo, and to find them means to render the text. This doesn't look for an id,
  // because an author can write one with entities, and a reviewer has to see that photo too.
  const named = (text: string) =>
    text.includes('![') ? photosNamedIn(splitFrontmatter(text)?.body ?? text, site.origin) : [];
  const [main, mainBefore] = [mainPhotoOf(source), mainPhotoOf(before)];
  const known = new Set([main, mainBefore, ...named(before)]);
  const inText = named(source).filter((id) => !known.has(id));
  const newMain = main === mainBefore ? null : main;
  const ids = newMain === null ? inText : [newMain, ...inText];
  const photo = await lookUpPhotos(photos, ids, viewer);
  return {
    main: newMain === null ? undefined : photo(newMain, 'main'),
    inText: inText.length ? renderPhotos(inText, { siteOrigin: site.origin, photo }) : '',
  };
}

/**
 * What the editor offers as the main photo: the one that is chosen, the one of the published page
 * and the photos in the text.
 */
export async function photoChoices(
  photos: D1PhotoRepository,
  { site }: GazetteerConfig,
  { mainPhoto, body }: Pick<PageFormFields, 'mainPhoto' | 'body'>,
  viewer: PhotoViewer,
  /** The source of the published page. */
  published: string | null,
): Promise<PhotoChoice[]> {
  const main = photoIdInPath(mainPhoto.trim());
  // Most texts have no photo, and to find them means to render the text.
  const hasPhotos = body.length <= LONGEST_TEXT && /[0-9a-f]{32}/.test(body);
  const inText = hasPhotos ? photosNamedIn(body, site.origin) : [];
  const named = [main, mainPhotoOf(published ?? ''), ...inText];
  const ids = [...new Set(named.filter((id) => id !== null))];
  const find = await lookUpPhotos(photos, ids, viewer);
  return ids.map((id) => ({ id, found: find(id, id === main ? 'main' : 'text') }));
}
