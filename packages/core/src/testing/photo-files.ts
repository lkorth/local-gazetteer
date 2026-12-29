/**
 * Photo files for tests, with everything that a phone or a stranger can put into one. The small
 * ones have the right parts but no real picture. `withJpegMetadata` works on real files too.
 */

/** What `withJpegMetadata` hides in a file. No cleaned file may have any of these words. */
export const SECRETS = [
  'GPS-SECRET',
  'XMP-SECRET',
  'IPTC-SECRET',
  'COMMENT-SECRET',
  'PREVIEW-SECRET',
  'MAKER-SECRET',
  'TRAILER-SECRET',
] as const;

export const text = (value: string) => Uint8Array.from(value, (char) => char.charCodeAt(0));

export function join(...parts: ArrayLike<number>[]): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(parts.flatMap((part) => Array.from(part)));
}

const u16 = (n: number) => [n >> 8, n & 0xff];
const u32 = (n: number) => [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
const u32le = (n: number) => u32(n).reverse();
const u24le = (n: number) => [n & 0xff, (n >> 8) & 0xff, n >> 16];

/** EXIF data with an orientation and a place, in either byte order. */
export function exif(orientation: number, littleEndian = false): Uint8Array {
  const order = (bytes: number[]) => (littleEndian ? [...bytes].reverse() : bytes);
  const short = (n: number) => order(u16(n));
  const long = (n: number) => order(u32(n));
  return join(
    text(littleEndian ? 'II*\0' : 'MM\0*'),
    long(8),
    short(3),
    // The camera, the orientation, and the place, whose values follow the list.
    [...short(0x010f), ...short(2), ...long(12), ...long(50)],
    [...short(0x0112), ...short(3), ...long(1), ...short(orientation), 0, 0],
    [...short(0x8825), ...short(4), ...long(1), ...long(62)],
    long(0),
    text('MAKER-SECRET'),
    text('GPS-SECRET'),
  );
}

/**
 * EXIF data with only an orientation, without the address of the next list at its end. Some
 * programs write it like this. It is shorter than the one that the engine writes.
 */
export const shortExif = (orientation: number) =>
  join(text('MM\0*'), u32(8), u16(1), u16(0x0112), u16(3), u32(1), u16(orientation), [0, 0]);

export function jpegSegment(marker: number, ...data: ArrayLike<number>[]): Uint8Array {
  const content = join(...data);
  return join([0xff, marker], u16(content.length + 2), content);
}

/** The start of a file up to the end of its JFIF part. */
export const JPEG_START = join(
  [0xff, 0xd8],
  jpegSegment(0xe0, text('JFIF\0'), [1, 1, 0, 0, 1, 0, 1, 0, 0]),
);
export const JPEG_END = Uint8Array.of(0xff, 0xd9);
export const COLOR_PROFILE = jpegSegment(0xe2, text('ICC_PROFILE\0'), [1, 1], text('PROFILE'));

/** The parts of a small JPEG between its start and its end. */
export function jpegPicture(width = 40, height = 30): Uint8Array {
  return join(
    jpegSegment(0xdb, [0], new Uint8Array(64).fill(1)),
    jpegSegment(0xc0, [8, ...u16(height), ...u16(width), 1, 1, 0x11, 0]),
    jpegSegment(0xc4, [0], new Uint8Array(16)),
    jpegSegment(0xda, [1, 1, 0, 0, 63, 0]),
    // Data with an escaped 0xff and a restart marker.
    [1, 2, 0xff, 0, 3, 0xff, 0xd0, 4],
  );
}

export const smallJpeg = (width?: number, height?: number) =>
  join(JPEG_START, jpegPicture(width, height), JPEG_END);

/** The same picture with all the metadata that a phone writes, and a video after its end. */
export function withJpegMetadata(jpeg: Uint8Array, orientation = 1): Uint8Array<ArrayBuffer> {
  return join(
    jpeg.subarray(0, 2),
    jpegSegment(0xe1, text('Exif\0\0'), exif(orientation), text('PREVIEW-SECRET')),
    jpegSegment(0xe1, text('http://ns.adobe.com/xap/1.0/\0XMP-SECRET')),
    jpegSegment(0xe2, text('MPF\0PREVIEW-SECRET')),
    jpegSegment(0xed, text('Photoshop 3.0\0IPTC-SECRET')),
    jpegSegment(0xfe, text('COMMENT-SECRET')),
    jpeg.subarray(2),
    // A second picture, as phones add for a preview or depth, and then a video.
    smallJpeg(),
    text('ftypmp42 TRAILER-SECRET'),
  );
}

export function pngChunk(name: string, ...data: ArrayLike<number>[]): Uint8Array {
  const content = join(...data);
  // Only the engine's own chunks need a right checksum, and it computes that itself.
  return join(u32(content.length), text(name), content, [0, 0, 0, 0]);
}

export const PNG_START = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
export const pngHeader = (width = 40, height = 30) =>
  pngChunk('IHDR', u32(width), u32(height), [8, 2, 0, 0, 0]);

/** A small PNG. `extra` goes in front of its data. */
export const smallPng = (...extra: Uint8Array[]) =>
  join(PNG_START, pngHeader(), ...extra, pngChunk('IDAT', [1, 2, 3]), pngChunk('IEND'));

export function webpChunk(name: string, ...data: ArrayLike<number>[]): Uint8Array {
  const content = join(...data);
  return join(text(name), u32le(content.length), content, content.length % 2 ? [0] : []);
}

export function webpFile(...chunks: Uint8Array[]): Uint8Array {
  const content = join(text('WEBP'), ...chunks);
  return join(text('RIFF'), u32le(content.length), content);
}

export const webpLossy = (width = 40, height = 30) =>
  webpChunk('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a], u16(width).reverse(), u16(height).reverse(), [7]);

export const webpLossless = (width = 40, height = 30) =>
  webpChunk('VP8L', [0x2f], u32le((width - 1) | ((height - 1) << 14)), [7]);

/** The part that starts an extended file. The flags say what else it has. */
export const webpExtended = (flags: number, width = 40, height = 30) =>
  webpChunk('VP8X', [flags, 0, 0, 0], u24le(width - 1), u24le(height - 1));
