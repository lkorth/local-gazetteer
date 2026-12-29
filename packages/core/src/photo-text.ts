import type { Element, ElementContent, Parents } from 'hast';
import type { Photo, PhotoFile, PhotoPicture } from './photos.js';
import {
  PHOTO_FORMATS,
  PHOTO_JPEG_WIDTH,
  PHOTO_PREFIX,
  isPhotoId,
  photoFileSize,
  photoMaker,
  photoPath,
} from './photos.js';

/**
 * Photos in the text of a page (decision 0025). The text names a photo as an image with the address
 * of its page, and everything else comes from the table of photos.
 */

/** Where the files of a photo are for this reader. */
export type PhotoFileAddress = (id: string, file: PhotoFile) => string;

/** Words of the site about a photo in a text, for an author or a reviewer. */
export interface PhotoNote {
  text: string;
  link?: { path: string; text: string };
}

/** What a reader sees where a text names a photo. */
export type PhotoInText =
  | {
      kind: 'photo';
      photo: Photo;
      file: PhotoFileAddress;
      /** The page of the photo for this reader. */
      page: string;
      note?: PhotoNote;
    }
  /** Only the note, for a photo that readers never see. */
  | { kind: 'note'; note: PhotoNote }
  /** Readers knew the photo, and it is gone. */
  | { kind: 'removed' };

/** What a page says in place of a photo that was removed. */
export const PHOTO_REMOVED = 'This photo was removed';

/** The path of a photo or of one of its files, for everyone, its uploader or a moderator. */
const ADDRESS = /^\/(?:media|(?:account|admin)\/photos)\/([0-9a-f]{32})(?:[-/][^/]*)?$/;

/**
 * The id of the photo that an image with this path shows, or null if there can be no such photo.
 * Undefined for any other image. The path of a file and the private paths count too, because people
 * copy them from the browser. With those, a page would go on showing a photo that was removed.
 */
export function photoIdOfImage(path: string): string | null | undefined {
  const decoded = decodePath(path);
  const id = ADDRESS.exec(decoded)?.[1];
  if (id !== undefined) return id;
  return decoded.startsWith(PHOTO_PREFIX) ? null : undefined;
}

/** Such a path anywhere in a text, up to the id. No letter, digit or `_` may follow the id. */
const ADDRESS_IN_TEXT = /(?<![\w-])\/?(?:media|(?:account|admin)\/photos)\/([0-9a-f]{32})(?!\w)/g;

/**
 * The id of the one photo that a text names, or null if it names none or more than one. The text is
 * what someone pastes into a form: the line for a page, an address, or the id itself.
 */
export function photoIdFromText(value: string): string | null {
  const text = value.trim();
  if (isPhotoId(text)) return text;
  const ids = new Set(Array.from(text.matchAll(ADDRESS_IN_TEXT), ([, id]) => id));
  const [id] = ids;
  return ids.size === 1 && id !== undefined ? id : null;
}

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** The line that puts a photo in a text. */
export function photoLine({ id, description }: Pick<Photo, 'id' | 'description'>): string {
  // Markdown takes a backslash before any of these signs.
  return `![${description.replace(/[\\[\]`*_~<>&^|!]/g, '\\$&')}](${photoPath(id)})`;
}

/** The attributes of every `<picture>` with a photo. */
export interface PhotoSources {
  /** The WebP files, for nearly every browser. */
  source: { type: string; srcSet: string; sizes?: string };
  /** The JPEG file, for the others, and the size that keeps room for the photo. */
  image: { src: string; width: number; height: number };
}

/**
 * The browser chooses the file, and `sizes` says how wide the photo is on the page. Without
 * `sizes`, there is only the smallest file, as for a list.
 */
export function photoSources(
  photo: PhotoPicture,
  file: PhotoFileAddress,
  sizes?: string,
): PhotoSources {
  const { id, widths } = photo;
  const webp = (width: number) => file(id, { width, format: 'webp' });
  const [smallest = 0] = widths;
  const srcSet = sizes
    ? widths.map((width) => `${webp(width)} ${photoFileSize(photo, width).width}w`).join(', ')
    : webp(smallest);
  return {
    source: { type: PHOTO_FORMATS.webp, srcSet, ...(sizes ? { sizes } : {}) },
    image: {
      src: file(id, { width: PHOTO_JPEG_WIDTH, format: 'jpg' }),
      ...photoFileSize(photo, sizes ? (widths.at(-1) ?? smallest) : smallest),
    },
  };
}

/** The width of a text in the built-in themes, `--measure`. */
const TEXT_SIZES = '(min-width: 43rem) 40rem, 100vw';

export interface PlacedPhotos {
  /** The photos that the text names, in its order. They may not exist. */
  ids: string[];
  /** The addresses of photos that show nothing, in the order of the text. */
  missing: string[];
}

/**
 * Puts the photos into the final tree of a text, after the sanitizer. So the sanitizer allows no
 * more than for other images, and nobody can write this markup. All words from the table are text
 * nodes or attributes, which are escaped.
 *
 * A photo is a block of its own. If it's in the middle of a paragraph, the paragraph ends before it
 * and goes on after it. A photo that shows nothing leaves no trace, also of the list item or the
 * link that held only the photo. The text leaves out the main photo in the same way.
 */
export function placePhotos(
  tree: Parents,
  origin: string,
  find: (id: string) => PhotoInText | undefined,
  mainPhoto?: string | null,
): PlacedPhotos {
  const ids = new Set<string>();
  const missing = new Set<string>();
  const blocks = new Set<ElementContent>();
  const isBlank = blankCheck();

  /** The block for an image, null for a photo that shows nothing, undefined for no photo. */
  const blockFor = ({ tagName, properties }: Element): Element | null | undefined => {
    if (tagName !== 'img' || typeof properties.src !== 'string') return undefined;
    const path = new URL(properties.src, origin).pathname;
    const id = photoIdOfImage(path);
    if (id === undefined) return undefined;
    if (id !== null) ids.add(id);
    // The page shows it already, so it isn't missing.
    if (id !== null && id === mainPhoto) return null;
    const found = id === null ? undefined : find(id);
    if (!found) {
      missing.add(path);
      return null;
    }
    const block = photoBlock(found, typeof properties.alt === 'string' ? properties.alt : '');
    blocks.add(block);
    return block;
  };

  /** Returns true if a photo below `parent` shows nothing. */
  const placeIn = (parent: Parents): boolean => {
    let lostAny = false;
    const children: ElementContent[] = [];
    for (const child of parent.children as ElementContent[]) {
      if (child.type !== 'element') {
        children.push(child);
        continue;
      }
      const block = blockFor(child);
      if (block) children.push(block);
      if (block === null) lostAny = true;
      if (block !== undefined) continue;
      const lost = placeIn(child);
      lostAny ||= lost;
      if (lost && !TABLE_PARTS.has(child.tagName) && isBlank(child)) continue;
      children.push(...(HOLDS_BLOCKS.has(child.tagName) ? [child] : split(child, blocks, isBlank)));
    }
    parent.children = children;
    return lostAny;
  };
  placeIn(tree);
  return { ids: [...ids], missing: [...missing] };
}

/** The elements of a text that can hold a block. */
const HOLDS_BLOCKS = new Set(['blockquote', 'div', 'li', 'ol', 'section', 'ul']);
/** Without one of its cells, a row would shift. */
const TABLE_PARTS = new Set(['table', 'thead', 'tbody', 'tr', 'th', 'td']);
for (const name of TABLE_PARTS) HOLDS_BLOCKS.add(name);

/** Takes the blocks out of an element that can hold only words, such as a paragraph or a link. */
function split(
  element: Element,
  blocks: ReadonlySet<ElementContent>,
  isBlank: (element: Element) => boolean,
): Element[] {
  if (!element.children.some((child) => blocks.has(child))) return [element];
  const part = (children: ElementContent[]) => {
    const copy = { ...element, children: trimmed(children) };
    return isBlank(copy) ? [] : [copy];
  };
  // Two halves of a heading would be two headings.
  if (/^h[1-6]$/.test(element.tagName))
    return [
      ...part(element.children.filter((child) => !blocks.has(child))),
      ...element.children.filter((child): child is Element => blocks.has(child)),
    ];
  const parts: Element[] = [];
  let words: ElementContent[] = [];
  for (const child of element.children) {
    if (!blocks.has(child)) {
      words.push(child);
      continue;
    }
    parts.push(...part(words), child as Element);
    words = [];
  }
  return [...parts, ...part(words)];
}

/** Without the spaces and line breaks at both ends. */
function trimmed(children: ElementContent[]): ElementContent[] {
  const isSpace = (node: ElementContent) =>
    (node.type === 'text' && !/\S/.test(node.value)) ||
    (node.type === 'element' && node.tagName === 'br');
  const start = children.findIndex((node) => !isSpace(node));
  const end = children.findLastIndex((node) => !isSpace(node));
  return start < 0 ? [] : children.slice(start, end + 1);
}

/**
 * Tells whether a reader sees nothing of an element. It remembers each answer, because the elements
 * around a photo ask about the same ones again. So ask only when nothing in the element changes.
 */
function blankCheck(): (element: Element) => boolean {
  const known = new Map<Element, boolean>();
  const isBlank = (element: Element): boolean => {
    let blank = known.get(element);
    if (blank === undefined) {
      blank = element.children.every((child) => {
        if (child.type !== 'element') return child.type !== 'text' || !/\S/.test(child.value);
        return !['img', 'input', 'hr'].includes(child.tagName) && isBlank(child);
      });
      known.set(element, blank);
    }
    return blank;
  };
  return isBlank;
}

function photoBlock(found: PhotoInText, alt: string): Element {
  if (found.kind === 'removed') return element('p', REMOVED, [text(PHOTO_REMOVED)]);
  if (found.kind === 'note') return element('p', REMOVED, noteContent(found.note));
  const { photo, file, page, note } = found;
  const { source, image } = photoSources(photo, file, TEXT_SIZES);
  // `photoPicture` in render writes the same markup. The service worker looks for it (`filesIn`).
  const picture = element('picture', {}, [
    element('source', { ...source }, []),
    element('img', { ...image, alt: alt || photo.description, loading: 'lazy' }, []),
  ]);
  const credit = link(page, `Photo by ${photoMaker(photo)}`);
  return element('figure', { className: ['photo-figure'] }, [
    picture,
    element('figcaption', {}, [
      ...(photo.caption ? [text(`${photo.caption} `)] : []),
      element('span', { className: ['photo-credit'] }, [credit]),
      ...(note
        ? [text(' '), element('span', { className: ['photo-note'] }, noteContent(note))]
        : []),
    ]),
  ]);
}

const REMOVED = { className: ['photo-removed'] };

function noteContent({ text: words, link: more }: PhotoNote): ElementContent[] {
  return more ? [text(`${words} `), link(more.path, more.text)] : [text(words)];
}

const text = (value: string) => ({ type: 'text' as const, value });
const link = (href: string, words: string) => element('a', { href }, [text(words)]);

function element(
  tagName: string,
  properties: Element['properties'],
  children: ElementContent[],
): Element {
  return { type: 'element', tagName, properties: { ...properties }, children };
}
