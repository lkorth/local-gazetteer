import type { Photo, PhotoInText } from '@local-gazetteer/core';
import {
  PHOTO_REMOVED,
  nearestPhotoWidth,
  photoFilePath,
  photoFileSize,
  photoMaker,
  photoPath,
  photoSources,
} from '@local-gazetteer/core';
import type { RenderContext } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';

/** The main photo of a page: at its top, in link previews and in structured data (decision 0026). */

/** What a browser without `srcset` loads, and what the offline copy of a page keeps. */
const DEFAULT_WIDTH = 800;
/** The services that show previews ask for about 1200 pixels. */
const PREVIEW_WIDTH = 1200;

/**
 * The main photo as `photoInText` gives it, or nothing. The stylesheet limits its height, so that
 * the text starts on the first screen of a phone. `sizes` follows those limits.
 */
export function mainPhoto(found: PhotoInText | undefined): RawHtml | '' {
  if (!found) return '';
  if (found.kind === 'removed') return html`<p class="photo-removed">${PHOTO_REMOVED}</p>\n`;
  if (found.kind === 'note') return html`<p class="photo-removed">${found.note.text}</p>\n`;
  const { photo, file, page, note } = found;
  const { src, srcSet, width, height } = photoSources(photo, file, DEFAULT_WIDTH);
  // A photo that is not wide leaves room for its caption at its side.
  const isTall = height >= width;
  const sizes = isTall ? '(min-width: 43rem) 24rem, 14rem' : '(min-width: 43rem) 40rem, 100vw';
  // The service worker looks for `src` at the start.
  return html`<figure class="main-photo${isTall ? ' main-photo--tall' : ''}">
<img src="${src}" srcset="${srcSet}" sizes="${sizes}" width="${width}" height="${height}" alt="${photo.description}">
<figcaption>${photo.caption ? html`<span class="main-photo-caption">${photo.caption}</span> ` : ''}<span class="photo-credit"><a href="${page}">Photo by ${photoMaker(photo)}</a></span>${note ? html` <span class="photo-note">${note.text}${note.link ? html` <a href="${note.link.path}">${note.link.text}</a>` : ''}</span>` : ''}</figcaption>
</figure>
`;
}

/** The photo if everyone may see it, for the parts of a page that other sites read. */
export function publicPhoto(found: PhotoInText | undefined): Photo | undefined {
  return found?.kind === 'photo' && found.photo.status === 'published' ? found.photo : undefined;
}

/** The file that other sites show, with its full address and its real size. */
function previewFile({ config }: RenderContext, photo: Photo) {
  const width = nearestPhotoWidth(photo.widths, PREVIEW_WIDTH) ?? PREVIEW_WIDTH;
  return {
    url: `${config.site.origin}${photoFilePath(photo.id, width)}`,
    ...photoFileSize(photo, width),
  };
}

/** The tags for a link preview with a large picture. */
export function previewTags(
  ctx: RenderContext,
  page: { title: string; description: string | undefined; path: string },
  photo: Photo,
): RawHtml {
  const { url, width, height } = previewFile(ctx, photo);
  const tag = (property: string, content: string | number) =>
    html`<meta property="${property}" content="${content}">\n`;
  return html`${tag('og:type', 'website')}${tag('og:title', page.title)}${page.description ? tag('og:description', page.description) : ''}${tag('og:url', `${ctx.config.site.origin}${page.path}`)}${tag('og:image', url)}${tag('og:image:type', 'image/webp')}${tag('og:image:width', width)}${tag('og:image:height', height)}${tag('og:image:alt', photo.description)}<meta name="twitter:card" content="summary_large_image">
`;
}

/** The photo in the structured data of a place. A license without an address is no `license`. */
export function imageData(ctx: RenderContext, photo: Photo): Readonly<Record<string, unknown>> {
  const { url, width, height } = previewFile(ctx, photo);
  return {
    '@type': 'ImageObject',
    contentUrl: url,
    url: `${ctx.config.site.origin}${photoPath(photo.id)}`,
    width,
    height,
    ...(photo.caption ? { caption: photo.caption } : {}),
    creator: { '@type': 'Person', name: photoMaker(photo) },
    ...(photo.licenseUrl ? { license: photo.licenseUrl } : {}),
  };
}
