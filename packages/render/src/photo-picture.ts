import type { PhotoFileAddress, PhotoPicture } from '@local-gazetteer/core';
import { photoSources } from '@local-gazetteer/core';
import type { RawHtml } from './html.js';
import { html } from './html.js';

interface PictureOptions {
  /** Empty if the words next to the photo say what it shows. */
  alt: string;
  /** How wide the photo is on the page. Without it, the browser gets the smallest file. */
  sizes?: string;
  className?: string;
  isLazy?: boolean;
}

/**
 * Every photo in a template: WebP files, and a JPEG file for a browser without WebP. The photos in
 * a text come from core with the same markup. The service worker looks for it (`filesIn`).
 */
export function photoPicture(
  photo: PhotoPicture,
  file: PhotoFileAddress,
  { alt, sizes, className, isLazy = false }: PictureOptions,
): RawHtml {
  const { source, image } = photoSources(photo, file, sizes);
  return html`<picture><source type="${source.type}" srcset="${source.srcSet}"${sizes ? html` sizes="${sizes}"` : ''}><img${className ? html` class="${className}"` : ''} src="${image.src}" width="${image.width}" height="${image.height}" alt="${alt}"${isLazy ? html` loading="lazy"` : ''}></picture>`;
}
