import type { Photo, PhotoInText } from '@local-gazetteer/core';
import {
  PHOTO_FORMATS,
  PHOTO_JPEG_WIDTH,
  PHOTO_REMOVED,
  photoCredit,
  photoFilePath,
  photoFileSize,
  photoMaker,
  photoPath,
} from '@local-gazetteer/core';
import type { RenderContext } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { photoPicture } from './photo-picture.js';

/** The main photo of a page: at its top, in link previews and in structured data (decision 0026). */

/**
 * The main photo as `photoInText` gives it, or nothing. It's as wide as the text. Only a photo that
 * isn't wide has a limit for its height on a wide screen, and `sizes` follows that.
 */
export function mainPhoto(found: PhotoInText | undefined): RawHtml | '' {
  if (!found) return '';
  if (found.kind === 'removed') return html`<p class="photo-removed">${PHOTO_REMOVED}</p>\n`;
  if (found.kind === 'note') return html`<p class="photo-removed">${found.note.text}</p>\n`;
  const { photo, file, page, note } = found;
  // On a wide screen, a photo that is not wide leaves room for its caption at its side.
  const isTall = photo.height >= photo.width;
  const sizes = isTall ? '(min-width: 43rem) 24rem, 100vw' : '(min-width: 43rem) 40rem, 100vw';
  return html`<figure class="main-photo${isTall ? ' main-photo--tall' : ''}">
${photoPicture(photo, file, { alt: photo.description, sizes })}
<figcaption>${photo.caption ? html`<span class="main-photo-caption">${photo.caption}</span> ` : ''}<span class="photo-credit"><a href="${page}">${photoCredit(photo)}</a></span>${note ? html` <span class="photo-note">${note.text}${note.link ? html` <a href="${note.link.path}">${note.link.text}</a>` : ''}</span>` : ''}</figcaption>
</figure>
`;
}

/** The photo if everyone may see it, for the parts of a page that other sites read. */
export function publicPhoto(found: PhotoInText | undefined): Photo | undefined {
  return found?.kind === 'photo' && found.photo.status === 'published' ? found.photo : undefined;
}

/** The JPEG file, because not every service takes WebP, with its full address and its real size. */
function previewFile({ config }: RenderContext, photo: Photo) {
  const path = photoFilePath(photo.id, { width: PHOTO_JPEG_WIDTH, format: 'jpg' });
  return { url: `${config.site.origin}${path}`, ...photoFileSize(photo, PHOTO_JPEG_WIDTH) };
}

/**
 * The tags for a link preview: with a large picture if the page has a public main photo, or else
 * without one. No other picture stands in (decision 0026).
 */
export function previewTags(
  ctx: RenderContext,
  page: { title: string; description: string | undefined; path: string },
  photo: Photo | undefined,
): RawHtml {
  const { origin, name } = ctx.config.site;
  const tag = (property: string, content: string | number) =>
    html`<meta property="${property}" content="${content}">\n`;
  const image = () => {
    if (!photo) return '';
    const { url, width, height } = previewFile(ctx, photo);
    return html`${tag('og:image', url)}${tag('og:image:type', PHOTO_FORMATS.jpg)}${tag('og:image:width', width)}${tag('og:image:height', height)}${tag('og:image:alt', photo.description)}`;
  };
  return html`${tag('og:type', 'website')}${tag('og:title', page.title)}${page.description ? tag('og:description', page.description) : ''}${tag('og:url', `${origin}${page.path}`)}${tag('og:site_name', name)}${image()}<meta name="twitter:card" content="${photo ? 'summary_large_image' : 'summary'}">
`;
}

/** A photo for search engines. A license without an address is no `license`. */
export function imageData(ctx: RenderContext, photo: Photo): Readonly<Record<string, unknown>> {
  const { url, width, height } = previewFile(ctx, photo);
  const page = `${ctx.config.site.origin}${photoPath(photo.id)}`;
  return {
    '@type': 'ImageObject',
    contentUrl: url,
    url: page,
    width,
    height,
    ...(photo.caption ? { caption: photo.caption } : {}),
    creator: { '@type': 'Person', name: photoMaker(photo) },
    creditText: photoMaker(photo),
    ...(photo.licenseUrl ? { license: photo.licenseUrl } : {}),
    acquireLicensePage: page,
  };
}
