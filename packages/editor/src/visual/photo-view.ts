/** A photo in the visual text. The text only has its address, and the site makes the files. */
import { photoIdOfImage } from '@local-gazetteer/core/writing';
import type { NodeViewConstructor } from '@milkdown/prose/view';

/**
 * The address of a photo of this site as a text has it, from that of the photo or one of its files.
 * Null for a picture from anywhere else, which readers don't see.
 */
export function ownPhoto(address: string): string | null {
  try {
    const { origin, pathname } = new URL(address, window.location.origin);
    const id = origin === window.location.origin && photoIdOfImage(pathname);
    return id ? `/media/${id}` : null;
  } catch {
    return null;
  }
}

export const photoView: NodeViewConstructor = (node) => {
  const { src, alt } = node.attrs as { src: string; alt: string };
  const dom = Object.assign(document.createElement('span'), { className: 'visual-photo' });
  const id = src.startsWith('/') && photoIdOfImage(src);
  const words = document.createElement('span');
  words.textContent = id
    ? alt || 'A photo without a description'
    : `Readers don’t see this picture, because it isn’t on this site: ${alt || src}`;
  if (id) {
    const picture = Object.assign(document.createElement('img'), { alt: '' });
    // A photo that waits for approval is only at its private address.
    const places = [`/media/${id}-320.webp`, `/account/photos/${id}/320.webp`];
    picture.addEventListener('error', () => {
      const next = places.shift();
      if (next) picture.src = next;
      else picture.remove();
    });
    picture.src = places.shift() ?? '';
    dom.append(picture);
  }
  dom.append(words);
  return { dom, ignoreMutation: () => true };
};
