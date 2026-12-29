/**
 * Reads the file of a photo from someone we don't know, and takes everything out of it that is not
 * needed to show the picture (decision 0024): the place and the time where a phone took it, the
 * preview inside it, comments, and whatever comes after its end, such as the video of a motion
 * photo. The picture is not encoded again, so it loses nothing.
 *
 * The rule is a list of what stays, never of what goes, so a kind of metadata that nobody thought
 * of goes too. A file that cannot be followed to its end is refused.
 */

export type PhotoType = 'image/jpeg' | 'image/png' | 'image/webp';

/** Why a file is no photo for this site. */
export type PhotoProblem =
  /** Not one of the types above. */
  | 'type'
  /** HEIC or AVIF. Their metadata lies in a container that we cannot clean safely. */
  | 'heif'
  | 'animation'
  /** It breaks off, or its parts do not fit together. */
  | 'damaged';

export interface CleanPhoto {
  type: PhotoType;
  /** The file without its metadata. It keeps the color profile and which way is up. */
  bytes: Uint8Array;
  /** The size as people see it, with the right side up. */
  width: number;
  height: number;
}

export type PhotoFileResult =
  { ok: true; photo: CleanPhoto } | { ok: false; problem: PhotoProblem };

/**
 * Checks and cleans a photo. The first bytes decide what it is, whatever its name or its sender
 * says. This works in the memory of `file`, because a second copy of a large photo can be more than
 * a Worker has, so `file` is of no use afterwards.
 *
 * Without `keepsOrientation`, the orientation goes too, and the size is that of the picture as it
 * lies in the file. That is for a picture that was turned already.
 */
export function cleanPhoto(
  file: Uint8Array,
  { keepsOrientation = true }: { keepsOrientation?: boolean } = {},
): PhotoFileResult {
  const clean = cleanerFor(file);
  if (typeof clean === 'string') return { ok: false, problem: clean };
  try {
    const photo = clean(file, keepsOrientation);
    return photo.width > 0 && photo.height > 0
      ? { ok: true, photo }
      : { ok: false, problem: 'damaged' };
  } catch (error) {
    if (error instanceof PhotoError) return { ok: false, problem: error.problem };
    // A read past the end of the file.
    if (error instanceof RangeError) return { ok: false, problem: 'damaged' };
    throw error;
  }
}

/** How much of a file `photoTypeProblem` needs. */
export const PHOTO_TYPE_BYTES = 12;

/** What the first bytes say against a file, before anyone reads the rest. */
export function photoTypeProblem(start: Uint8Array): PhotoProblem | null {
  const clean = cleanerFor(start);
  return typeof clean === 'string' ? clean : null;
}

class PhotoError extends Error {
  constructor(readonly problem: PhotoProblem) {
    super(problem);
  }
}

const damaged = () => new PhotoError('damaged');

type Cleaner = (file: Uint8Array, keepsOrientation: boolean) => CleanPhoto;

function cleanerFor(file: Uint8Array): Cleaner | PhotoProblem {
  if (startsWith(file, [0xff, 0xd8, 0xff])) return cleanJpeg;
  if (startsWith(file, PNG_SIGNATURE)) return cleanPng;
  if (textAt(file, 0, 4) === 'RIFF' && textAt(file, 8, 4) === 'WEBP') return cleanWebp;
  if (textAt(file, 4, 4) === 'ftyp' && /^(?:avi|he[iv]|mif|msf)/.test(textAt(file, 8, 4)))
    return 'heif';
  return 'type';
}

/**
 * Moves the parts that stay to the front of the file. Each part is at or behind the place where it
 * goes, so nothing is overwritten before it was read.
 */
class Compactor {
  private end = 0;
  private target: Uint8Array;

  constructor(private readonly file: Uint8Array) {
    this.target = file;
  }

  keep(start: number, end: number): void {
    if (this.target === this.file) this.file.copyWithin(this.end, start, end);
    else this.target.set(this.file.subarray(start, end), this.end);
    this.end += end - start;
  }

  /**
   * Writes other bytes in place of a part of the file that ends at `before`. They can be longer
   * than that part: a few programs write shorter EXIF data than we do. Only then is there a second
   * copy, with room for these bytes.
   */
  put(bytes: Uint8Array, before: number): void {
    if (this.target === this.file && this.end + bytes.length > before) {
      this.target = new Uint8Array(this.file.length + bytes.length);
      this.target.set(this.file.subarray(0, this.end));
    }
    this.target.set(bytes, this.end);
    this.end += bytes.length;
  }

  result(): Uint8Array {
    return this.target.subarray(0, this.end);
  }
}

// JPEG: a list of segments, each with a marker and a length. The data of the picture follows a
// segment without a length, and ends before the next marker.

const JPEG = {
  startOfImage: 0xd8,
  endOfImage: 0xd9,
  startOfScan: 0xda,
  /** The tables that the decoder needs. */
  tables: new Set([0xdb, 0xc4, 0xdd]),
  quantization: 0xdb,
  restartInterval: 0xdd,
  /** Baseline, extended and progressive. Browsers show no others. */
  frames: new Set([0xc0, 0xc1, 0xc2]),
  comment: 0xfe,
} as const;

function cleanJpeg(file: Uint8Array, keepsOrientation: boolean): CleanPhoto {
  const view = viewOf(file);
  const out = new Compactor(file);
  out.keep(0, 2);
  let at = 2;
  let size: { width: number; height: number } | undefined;
  let orientation: number | undefined;
  let scans = 0;
  for (;;) {
    if (view.getUint8(at) !== 0xff) throw damaged();
    // A marker can have more than one 0xff in front.
    while (view.getUint8(at + 1) === 0xff) at++;
    const marker = view.getUint8(at + 1);
    if (marker === JPEG.endOfImage) {
      if (!scans) throw damaged();
      out.keep(at, at + 2);
      break;
    }
    const isApp = marker >= 0xe0 && marker <= 0xef;
    const isFrame = JPEG.frames.has(marker);
    const isScan = marker === JPEG.startOfScan;
    if (!isApp && !isFrame && !isScan && !JPEG.tables.has(marker) && marker !== JPEG.comment)
      throw damaged();
    const length = view.getUint16(at + 2);
    const end = at + 2 + length;
    if (length < 2 || end > file.length) throw damaged();
    if (!isApp && marker !== JPEG.comment && !jpegPartFits(file, marker, at + 4, end))
      throw damaged();

    if (isApp) {
      const app = marker - 0xe0;
      if (app === 0 && length >= 16 && textAt(file, at + 4, 5) === 'JFIF\0') {
        // With no preview: the last two numbers are its size.
        const jfif = file.slice(at, at + 18);
        jfif.set([0, 16], 2);
        jfif.set([0, 0], 16);
        out.put(jfif, end);
      } else if (app === 1 && length >= 8 && textAt(file, at + 4, 6) === 'Exif\0\0') {
        const found = keepsOrientation ? orientationIn(file.subarray(at + 10, end)) : undefined;
        if (orientation === undefined && found !== undefined) {
          orientation = found;
          if (found !== 1)
            out.put(join([0xff, 0xe1, 0, 34], latin1('Exif\0\0'), minimalTiff(found)), end);
        }
      } else if (
        (app === 2 && length >= 14 && textAt(file, at + 4, 12) === 'ICC_PROFILE\0') ||
        // It says how the colors are stored.
        (app === 14 && length === 14 && textAt(file, at + 4, 5) === 'Adobe')
      )
        out.keep(at, end);
    } else if (marker !== JPEG.comment) {
      if (isFrame) {
        if (size) throw damaged();
        size = { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
      }
      out.keep(at, end);
    }
    at = end;
    if (isScan) {
      if (!size) throw damaged();
      scans++;
      at = endOfScan(file, end);
      out.keep(end, at);
    }
  }
  return finished('image/jpeg', out, size, orientation);
}

/**
 * True if a part has the length that its own numbers ask for. Decoders ignore what comes after
 * them, so that would be a place to hide something.
 */
function jpegPartFits(file: Uint8Array, marker: number, start: number, end: number): boolean {
  const byte = (at: number) => file[at] ?? 0;
  const length = end - start;
  if (JPEG.frames.has(marker)) return length >= 9 && length === 6 + 3 * byte(start + 5);
  if (marker === JPEG.startOfScan) return length >= 6 && length === 4 + 2 * byte(start);
  if (marker === JPEG.restartInterval) return length === 2;
  // The others hold one or more tables.
  let at = start;
  while (at < end)
    if (marker === JPEG.quantization) at += byte(at) >> 4 ? 129 : 65;
    else at += 17 + file.subarray(at + 1, at + 17).reduce((sum, count) => sum + count, 0);
  return length > 0 && at === end;
}

/** The place of the next marker that is not part of the data of the picture. */
function endOfScan(file: Uint8Array, start: number): number {
  for (let at = start; ;) {
    at = file.indexOf(0xff, at);
    const next = at < 0 ? undefined : file[at + 1];
    if (next === undefined) throw damaged();
    // 0xff in the data has a zero behind it. The others let a decoder start again.
    if (next === 0 || (next >= 0xd0 && next <= 0xd7)) at += 2;
    else if (next === 0xff) at++;
    else return at;
  }
}

// PNG: a list of chunks with a length, a name and a checksum.

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/**
 * The chunks that stay: the picture, transparency, and what the colors mean. Each one has the
 * lengths that make sense, because decoders ignore the rest, and something could hide there. Only
 * the data of the picture can come more than once.
 */
const PNG_KEPT = new Map<string, (length: number, colorType: number) => boolean>([
  ['IHDR', (length) => length === 13],
  ['PLTE', (length) => length > 0 && length <= 768 && length % 3 === 0],
  ['IDAT', () => true],
  ['IEND', (length) => length === 0],
  [
    'tRNS',
    (length, colorType) =>
      colorType === 0 ? length === 2 : colorType === 2 ? length === 6 : length <= 256,
  ],
  ['gAMA', (length) => length === 4],
  ['cHRM', (length) => length === 32],
  ['sRGB', (length) => length === 1],
  ['iCCP', () => true],
  ['cICP', (length) => length === 4],
  ['sBIT', (length) => length >= 1 && length <= 4],
]);

function cleanPng(file: Uint8Array, keepsOrientation: boolean): CleanPhoto {
  const view = viewOf(file);
  const out = new Compactor(file);
  out.keep(0, 8);
  let at = 8;
  let size: { width: number; height: number } | undefined;
  let orientation: number | undefined;
  const seen = new Set<string>();
  for (;;) {
    const length = view.getUint32(at);
    const name = textAt(file, at + 4, 4);
    const end = at + 12 + length;
    if (end > file.length || !/^[A-Za-z]{4}$/.test(name)) throw damaged();
    if ((name === 'IHDR') !== !size) throw damaged();
    if (name === 'acTL' || name === 'fcTL' || name === 'fdAT') throw new PhotoError('animation');
    const fits = PNG_KEPT.get(name);
    if (fits) {
      // The color type is at a fixed place, because the first chunk is.
      if (!fits(length, file[25] ?? 0) || (name !== 'IDAT' && seen.has(name))) throw damaged();
      seen.add(name);
      if (name === 'IHDR')
        size = { width: view.getUint32(at + 8), height: view.getUint32(at + 12) };
      out.keep(at, end);
    } else if (name === 'eXIf') {
      const found = keepsOrientation ? orientationIn(file.subarray(at + 8, end - 4)) : undefined;
      if (orientation === undefined && found !== undefined) {
        orientation = found;
        if (found !== 1) out.put(pngChunk('eXIf', minimalTiff(found)), end);
      }
    }
    // A capital letter in front means that a decoder cannot do without the chunk.
    else if (/^[A-Z]/.test(name)) throw damaged();
    at = end;
    if (name === 'IEND') break;
  }
  if (!seen.has('IDAT')) throw damaged();
  return finished('image/png', out, size, orientation);
}

function pngChunk(name: string, data: Uint8Array): Uint8Array {
  const named = join(latin1(name), data);
  const chunk = new Uint8Array(named.length + 8);
  const view = viewOf(chunk);
  view.setUint32(0, data.length);
  chunk.set(named, 4);
  view.setUint32(chunk.length - 4, crc32(named));
  return chunk;
}

/** The checksum of PNG. Only for short data, because it is slow. */
function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

// WebP: a RIFF file, which is a list of chunks with a name and a length. A simple file has only the
// picture. An extended one starts with VP8X, which says what else there is.

const WEBP_HAS = { colorProfile: 0x20, transparency: 0x10, exif: 0x08, animation: 0x02 } as const;

function cleanWebp(file: Uint8Array, keepsOrientation: boolean): CleanPhoto {
  const view = viewOf(file);
  const out = new Compactor(file);
  const fileEnd = 8 + view.getUint32(4, true);
  if (fileEnd > file.length) throw damaged();
  out.keep(0, 12);
  let canvas: { width: number; height: number } | undefined;
  let size: { width: number; height: number } | undefined;
  let orientation: number | undefined;
  let has = 0;
  for (let at = 12; at < fileEnd;) {
    const name = textAt(file, at, 4);
    const data = at + 8;
    const length = view.getUint32(at + 4, true);
    // Chunks start at even places. Some writers leave out the last filler.
    const end = Math.min(data + length + (length % 2), fileEnd);
    if (data + length > fileEnd) throw damaged();
    if (name === 'ANIM' || name === 'ANMF') throw new PhotoError('animation');
    if (name === 'VP8X') {
      if (at !== 12 || length !== 10) throw damaged();
      if (view.getUint8(data) & WEBP_HAS.animation) throw new PhotoError('animation');
      canvas = { width: uint24(view, data + 4) + 1, height: uint24(view, data + 7) + 1 };
      out.keep(at, end);
    } else if (name === 'VP8 ' || name === 'VP8L') {
      if (size || length < (name === 'VP8 ' ? 10 : 5)) throw damaged();
      size = name === 'VP8 ' ? lossySize(view, data) : losslessSize(view, data);
      out.keep(at, end);
    } else if (canvas && !size && (name === 'ICCP' || name === 'ALPH')) {
      const flag = name === 'ICCP' ? WEBP_HAS.colorProfile : WEBP_HAS.transparency;
      if (has & flag) throw damaged();
      has |= flag;
      out.keep(at, end);
    } else if (canvas && keepsOrientation && name === 'EXIF' && orientation === undefined) {
      const prefix = textAt(file, data, 6) === 'Exif\0\0' ? 6 : 0;
      orientation = orientationIn(file.subarray(data + prefix, data + length));
      if (orientation !== undefined && orientation !== 1) {
        has |= WEBP_HAS.exif;
        out.put(join(latin1('EXIF'), [26, 0, 0, 0], minimalTiff(orientation)), end);
      }
    }
    at = end;
  }
  if (canvas && (canvas.width !== size?.width || canvas.height !== size.height)) throw damaged();
  const photo = finished('image/webp', out, size, orientation);
  const result = viewOf(photo.bytes);
  result.setUint32(4, photo.bytes.length - 8, true);
  // The lossless kind says in the picture itself if it is transparent, so that bit stays.
  // The three bytes behind it have no use.
  if (canvas) {
    const transparency = result.getUint8(20) & WEBP_HAS.transparency;
    result.setUint32(20, has | transparency, true);
  }
  return photo;
}

function lossySize(view: DataView, data: number) {
  // The first frame has to be a whole picture, which starts with this code.
  if ((view.getUint8(data) & 1) !== 0 || uint24(view, data + 3) !== 0x2a019d) throw damaged();
  return {
    width: view.getUint16(data + 6, true) & 0x3fff,
    height: view.getUint16(data + 8, true) & 0x3fff,
  };
}

function losslessSize(view: DataView, data: number) {
  if (view.getUint8(data) !== 0x2f) throw damaged();
  const bits = view.getUint32(data + 1, true);
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
}

// Which way is up. Cameras store the picture as the sensor saw it, and one number in the EXIF data
// says how to turn it. EXIF data is a TIFF file.

const ORIENTATION_TAG = 0x0112;

/** The number from 1 to 8 in a TIFF file, or undefined if it has none that makes sense. */
function orientationIn(tiff: Uint8Array): number | undefined {
  const view = viewOf(tiff);
  const order = textAt(tiff, 0, 4);
  if (order !== 'II*\0' && order !== 'MM\0*') return undefined;
  const little = order === 'II*\0';
  try {
    const list = view.getUint32(4, little);
    const count = view.getUint16(list, little);
    for (let i = 0; i < count; i++) {
      const entry = list + 2 + i * 12;
      if (view.getUint16(entry, little) !== ORIENTATION_TAG) continue;
      const value = view.getUint16(entry + 8, little);
      return value >= 1 && value <= 8 ? value : undefined;
    }
  } catch (error) {
    // Broken metadata says nothing about the picture.
    if (!(error instanceof RangeError)) throw error;
  }
  return undefined;
}

/** A TIFF file of 26 bytes that holds the orientation and nothing else. */
function minimalTiff(orientation: number): Uint8Array {
  const tiff = new Uint8Array(26);
  const view = viewOf(tiff);
  tiff.set(latin1('MM\0*'));
  view.setUint32(4, 8);
  view.setUint16(8, 1);
  view.setUint16(10, ORIENTATION_TAG);
  view.setUint16(12, 3);
  view.setUint32(14, 1);
  view.setUint16(18, orientation);
  return tiff;
}

function finished(
  type: PhotoType,
  out: Compactor,
  size: { width: number; height: number } | undefined,
  orientation = 1,
): CleanPhoto {
  if (!size) throw damaged();
  // From 5 on, the picture lies on its side.
  const { width, height } = orientation >= 5 ? { width: size.height, height: size.width } : size;
  return { type, bytes: out.result(), width, height };
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

const uint24 = (view: DataView, at: number) =>
  view.getUint16(at, true) | (view.getUint8(at + 2) << 16);

const startsWith = (file: Uint8Array, bytes: readonly number[]) =>
  bytes.every((byte, i) => file[i] === byte);

/** The bytes as text, one character for each. Shorter at the end of the file. */
const textAt = (file: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...file.subarray(at, at + length));

const latin1 = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

function join(...parts: ArrayLike<number>[]): Uint8Array {
  const joined = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}
