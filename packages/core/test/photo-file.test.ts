import { describe, expect, it } from 'vitest';
import type { CleanPhoto } from '../src/index.js';
import { cleanPhoto } from '../src/index.js';
import {
  COLOR_PROFILE,
  JPEG_END,
  JPEG_START,
  PNG_START,
  SECRETS,
  exif,
  join,
  jpegPicture,
  jpegSegment,
  pngChunk,
  pngHeader,
  shortExif,
  smallJpeg,
  smallPng,
  text,
  webpChunk,
  webpExtended,
  webpFile,
  webpLossless,
  webpLossy,
  withJpegMetadata,
} from '../src/testing/index.js';

/** Computed with `zlib.crc32` of Python. */
const CRC_OF_ORIENTATION_6 = [214, 103, 75, 105];

const asText = (bytes: Uint8Array) => String.fromCharCode(...bytes);

/** Cleans a copy, because the original is of no use afterwards. */
function clean(file: Uint8Array): CleanPhoto {
  const result = cleanPhoto(file.slice());
  if (!result.ok) throw new Error(result.problem);
  // Nothing is left to clean the second time.
  const again = cleanPhoto(result.photo.bytes.slice());
  expect(again).toEqual(result);
  return result.photo;
}

const problem = (file: Uint8Array) => {
  const result = cleanPhoto(file.slice());
  return result.ok ? null : result.problem;
};

describe('cleanPhoto', () => {
  it.each([
    ['an SVG', text('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'type'],
    ['a web page', text('<!doctype html><script>alert(1)</script>'), 'type'],
    ['a PDF', text('%PDF-1.7'), 'type'],
    ['a GIF', text('GIF89a'), 'type'],
    ['nothing', new Uint8Array(0), 'type'],
    ['a HEIC photo', join([0, 0, 0, 24], text('ftypheic')), 'heif'],
    ['an AVIF photo', join([0, 0, 0, 24], text('ftypavif')), 'heif'],
    ['a video', join([0, 0, 0, 24], text('ftypmp42')), 'type'],
  ])('refuses %s', (_, file, expected) => {
    expect(problem(file)).toBe(expected);
  });
});

describe('cleanPhoto with a JPEG', () => {
  it('leaves a file without metadata as it is', () => {
    const file = smallJpeg();
    const photo = clean(file);
    expect(photo).toMatchObject({ type: 'image/jpeg', width: 40, height: 30 });
    expect(photo.bytes).toEqual(file);
  });

  it('removes everything that is not the picture', () => {
    const file = withJpegMetadata(smallJpeg());
    for (const secret of SECRETS) expect(asText(file)).toContain(secret);
    expect(clean(file).bytes).toEqual(smallJpeg());
  });

  it('keeps the color profile, and nothing else that an application wrote', () => {
    const adobe = jpegSegment(0xee, text('Adobe'), [0, 100, 0, 0, 0, 0, 1]);
    const unknown = jpegSegment(0xe5, text('GPS-SECRET'));
    const file = join(JPEG_START, unknown, COLOR_PROFILE, adobe, jpegPicture(), JPEG_END);
    expect(clean(file).bytes).toEqual(
      join(JPEG_START, COLOR_PROFILE, adobe, jpegPicture(), JPEG_END),
    );
  });

  it('removes the preview in the JFIF part', () => {
    const start = jpegSegment(0xe0, text('JFIF\0'), [1, 1, 0, 0, 1, 0, 1, 1, 1, 9, 9, 9]);
    const file = join([0xff, 0xd8], start, jpegPicture(), JPEG_END);
    expect(clean(file).bytes).toEqual(smallJpeg());
  });

  it.each([
    [2, 40, 30],
    [3, 40, 30],
    [6, 30, 40],
    [8, 30, 40],
  ])('keeps the orientation %i, and nothing else of the EXIF data', (value, width, height) => {
    for (const little of [false, true]) {
      const segment = jpegSegment(0xe1, text('Exif\0\0'), exif(value, little));
      const file = join([0xff, 0xd8], segment, jpegPicture(), JPEG_END);
      const photo = clean(file);
      expect(photo).toMatchObject({ width, height });
      expect(asText(photo.bytes)).not.toContain('SECRET');
      // Length and marker, the name, and a list with one entry.
      expect(photo.bytes.length).toBe(2 + 36 + jpegPicture().length + 2);
    }
  });

  it('ignores EXIF data that makes no sense', () => {
    for (const data of [exif(9), exif(6).subarray(0, 14), text('nonsense'), new Uint8Array(0)]) {
      const segment = jpegSegment(0xe1, text('Exif\0\0'), data);
      const photo = clean(join([0xff, 0xd8], segment, jpegPicture(), JPEG_END));
      expect(photo.width).toBe(40);
      expect(photo.bytes).toEqual(join([0xff, 0xd8], jpegPicture(), JPEG_END));
    }
  });

  it('refuses a file that breaks off, wherever that is', () => {
    const file = join(JPEG_START, COLOR_PROFILE, jpegPicture(), JPEG_END);
    for (let length = 3; length < file.length; length++)
      expect(problem(file.subarray(0, length)), `${length} bytes`).toBe('damaged');
  });

  it('refuses parts that do not belong in a photo', () => {
    const [, ...picture] = [0, ...jpegPicture()];
    const file = (...parts: ArrayLike<number>[]) => join(JPEG_START, ...parts, JPEG_END);
    expect(problem(file())).toBe('damaged');
    expect(problem(file(jpegPicture(0, 30)))).toBe('damaged');
    // Two pictures in one, of which only one says how large it is.
    expect(problem(file(picture, jpegSegment(0xc0, [8, 0, 9, 0, 9, 1, 1, 0x11, 0])))).toBe(
      'damaged',
    );
    // A kind of JPEG that browsers cannot show, and bytes between two parts.
    expect(problem(file(jpegSegment(0xc3, [8, 0, 9, 0, 9, 1, 1, 0x11, 0])))).toBe('damaged');
    expect(problem(file([1, 2, 3], picture))).toBe('damaged');
  });
});

describe('cleanPhoto with the JPEG files that cameras write', () => {
  const segment = jpegSegment;
  const scan = (...data: number[]) => join(segment(0xda, [1, 1, 0, 0, 63, 0]), data);

  it('keeps every scan and table of a progressive file, and its restart markers', () => {
    const picture = join(
      segment(0xdb, [0], new Uint8Array(64).fill(1), [0x11], new Uint8Array(128).fill(1)),
      segment(0xdd, [0, 4]),
      segment(0xc2, [8, 0, 30, 0, 40, 1, 1, 0x11, 0]),
      segment(0xc4, [0], new Uint8Array(16), [0x10, 2], new Uint8Array(15), [7, 8]),
      scan(1, 0xff, 0, 0xff, 0xd0, 2, 0xff, 0xd7, 3),
      segment(0xc4, [0x11], new Uint8Array(16)),
      scan(4, 5),
    );
    const file = join(JPEG_START, picture, JPEG_END);
    expect(clean(file)).toMatchObject({ width: 40, height: 30 });
    expect(clean(file).bytes).toEqual(file);
  });

  it('allows more than one 0xff in front of a marker', () => {
    const fill = [0xff, 0xff];
    const file = join([0xff, 0xd8], fill, jpegPicture(), fill, JPEG_END);
    expect(clean(file)).toMatchObject({ width: 40, height: 30 });
  });

  it('keeps every part of a long color profile, and no second picture', () => {
    const profile = (part: number) =>
      segment(0xe2, text('ICC_PROFILE\0'), [part, 2], text(`PROFILE ${part}`));
    const file = join(
      JPEG_START,
      profile(1),
      segment(0xe2, text('MPF\0'), text('PREVIEW-SECRET')),
      profile(2),
      jpegPicture(),
      JPEG_END,
      withJpegMetadata(smallJpeg(90, 90)),
    );
    expect(clean(file).bytes).toEqual(
      join(JPEG_START, profile(1), profile(2), jpegPicture(), JPEG_END),
    );
  });
});

describe('cleanPhoto with parts that have the wrong length', () => {
  const HIDDEN = text('GPS-SECRET');

  it('refuses a JPEG with anything behind the numbers of a part', () => {
    const picture = {
      0xdb: join([0], new Uint8Array(64).fill(1)),
      0xc0: Uint8Array.of(8, 0, 30, 0, 40, 1, 1, 0x11, 0),
      0xdd: Uint8Array.of(0, 4),
      0xc4: join([0], new Uint8Array(16)),
      0xda: Uint8Array.of(1, 1, 0, 0, 63, 0),
    };
    const order = [0xdb, 0xc0, 0xdd, 0xc4, 0xda] as const;
    const file = (change?: { marker: number; to: (data: Uint8Array) => Uint8Array }) =>
      join(
        JPEG_START,
        ...order.map((marker) => {
          const data = picture[marker];
          return jpegSegment(marker, change?.marker === marker ? change.to(data) : data);
        }),
        [1, 2, 3],
        JPEG_END,
      );
    expect(problem(file())).toBeNull();
    for (const marker of order) {
      const name = marker.toString(16);
      expect(problem(file({ marker, to: (data) => join(data, HIDDEN) })), name).toBe('damaged');
      expect(problem(file({ marker, to: (data) => data.slice(0, -1) })), name).toBe('damaged');
      expect(problem(file({ marker, to: () => new Uint8Array(0) })), name).toBe('damaged');
    }
  });

  it('refuses a PNG with anything behind the values of a chunk', () => {
    for (const [name, right] of [
      ['gAMA', 4],
      ['cHRM', 32],
      ['sRGB', 1],
      ['cICP', 4],
      ['sBIT', 3],
      ['tRNS', 6],
      ['PLTE', 6],
    ] as const) {
      const chunk = pngChunk(name, new Uint8Array(right));
      expect(problem(smallPng(chunk)), name).toBeNull();
      expect(problem(smallPng(pngChunk(name, new Uint8Array(right), HIDDEN))), name).toBe(
        'damaged',
      );
      // Many of the same kind can hide something too.
      expect(problem(smallPng(chunk, chunk)), name).toBe('damaged');
    }
    const end = (...data: ArrayLike<number>[]) =>
      join(PNG_START, pngHeader(), pngChunk('IDAT', [1]), pngChunk('IEND', ...data));
    expect(problem(end())).toBeNull();
    expect(problem(end(HIDDEN))).toBe('damaged');
  });

  it('refuses a PNG chunk whose name has no four letters', () => {
    for (const name of ['\0BAD', 'ab1d', 'ab d'])
      expect(problem(smallPng(pngChunk(name, HIDDEN))), name).toBe('damaged');
  });

  it('refuses a WebP picture that is too short for its size, or parts that come twice', () => {
    const lossy = webpLossy().subarray(8);
    const lossless = webpLossless().subarray(8);
    // The next chunk has what a careless reader takes for the picture.
    expect(problem(webpFile(webpChunk('VP8 '), webpChunk('JUNK', lossy)))).toBe('damaged');
    expect(problem(webpFile(webpChunk('VP8 ', lossy.subarray(0, 9))))).toBe('damaged');
    expect(problem(webpFile(webpChunk('VP8L', lossless.subarray(0, 4))))).toBe('damaged');
    for (const name of ['ICCP', 'ALPH']) {
      const part = webpChunk(name, HIDDEN);
      expect(problem(webpFile(webpExtended(0), part, webpLossy())), name).toBeNull();
      expect(problem(webpFile(webpExtended(0), part, part, webpLossy())), name).toBe('damaged');
    }
  });

  it('empties the unused bytes in the first part of an extended WebP file', () => {
    const file = webpFile(webpExtended(0), webpLossy());
    const marked = file.slice();
    marked.set(text('GPS'), 21);
    expect(clean(marked).bytes).toEqual(file);
  });
});

describe('cleanPhoto with EXIF data that is shorter than usual', () => {
  it.each([
    [
      'JPEG',
      join(
        [0xff, 0xd8],
        jpegSegment(0xe1, text('Exif\0\0'), shortExif(6)),
        jpegPicture(),
        JPEG_END,
      ),
    ],
    ['PNG', smallPng(pngChunk('eXIf', shortExif(6)))],
    ['WebP', webpFile(webpExtended(8), webpLossy(), webpChunk('EXIF', shortExif(6)))],
  ])('keeps the orientation of a %s file', (_, file) => {
    // `clean` also reads the result again, with the orientation that it got.
    expect(clean(file)).toMatchObject({ width: 30, height: 40 });
  });
});

describe('cleanPhoto for a picture that is turned already', () => {
  it('takes the orientation out, and says how the picture lies in the file', () => {
    const file = webpFile(webpExtended(8), webpLossy(), webpChunk('EXIF', exif(6)));
    const result = cleanPhoto(file, { keepsOrientation: false });
    expect(result).toEqual({
      ok: true,
      photo: {
        type: 'image/webp',
        bytes: webpFile(webpExtended(0), webpLossy()),
        width: 40,
        height: 30,
      },
    });
  });
});

describe('cleanPhoto with a PNG', () => {
  it('keeps the picture and its colors', () => {
    const kept = [pngChunk('gAMA', [0, 0, 1, 2]), pngChunk('iCCP', text('PROFILE'))];
    const file = join(
      smallPng(
        pngChunk('tEXt', text('COMMENT-SECRET')),
        ...kept,
        pngChunk('iTXt', text('XMP-SECRET')),
        pngChunk('eXIf', exif(1)),
        pngChunk('tIME', [7, 230, 1, 1, 1, 1, 1]),
      ),
      text('TRAILER-SECRET'),
    );
    const photo = clean(file);
    expect(photo).toMatchObject({ type: 'image/png', width: 40, height: 30 });
    expect(photo.bytes).toEqual(smallPng(...kept));
  });

  it('keeps the orientation in a chunk with a right checksum', () => {
    const photo = clean(smallPng(pngChunk('eXIf', exif(6))));
    expect(photo).toMatchObject({ width: 30, height: 40 });
    expect(asText(photo.bytes)).not.toContain('SECRET');
    const at = asText(photo.bytes).indexOf('eXIf');
    expect([...photo.bytes.subarray(at + 30, at + 34)]).toEqual(CRC_OF_ORIENTATION_6);
  });

  it('refuses an animation', () => {
    expect(problem(smallPng(pngChunk('acTL', new Uint8Array(8))))).toBe('animation');
  });

  it('refuses a file that breaks off or has parts that nobody knows', () => {
    const file = smallPng(pngChunk('gAMA', [0, 0, 1, 2]));
    for (let length = 8; length < file.length; length++)
      expect(problem(file.subarray(0, length)), `${length} bytes`).toBe('damaged');
    expect(problem(smallPng(pngChunk('ABCD')))).toBe('damaged');
    expect(problem(smallPng(pngHeader()))).toBe('damaged');
    expect(problem(join(PNG_START, pngHeader(), pngChunk('IEND')))).toBe('damaged');
    expect(problem(join(PNG_START, pngChunk('IDAT', [1]), pngChunk('IEND')))).toBe('damaged');
  });
});

describe('cleanPhoto with a WebP file', () => {
  it.each([
    ['lossy', webpLossy()],
    ['lossless', webpLossless()],
  ])('leaves a simple %s file as it is', (_, picture) => {
    const photo = clean(webpFile(picture));
    expect(photo).toMatchObject({ type: 'image/webp', width: 40, height: 30 });
    expect(photo.bytes).toEqual(webpFile(picture));
  });

  it('keeps the color profile and transparency of an extended file', () => {
    const profile = webpChunk('ICCP', text('PROFILE'));
    const alpha = webpChunk('ALPH', [1, 2, 3]);
    const file = join(
      webpFile(
        webpExtended(0x3c),
        profile,
        alpha,
        webpLossy(),
        webpChunk('EXIF', exif(1)),
        webpChunk('XMP ', text('XMP-SECRET')),
        webpChunk('ABCD', text('COMMENT-SECRET')),
      ),
      text('TRAILER-SECRET'),
    );
    expect(clean(file).bytes).toEqual(webpFile(webpExtended(0x30), profile, alpha, webpLossy()));
  });

  it('keeps the orientation, with and without the prefix that some programs write', () => {
    for (const prefix of ['', 'Exif\0\0']) {
      const data = webpChunk('EXIF', text(prefix), exif(8, true));
      const photo = clean(webpFile(webpExtended(0x08), webpLossy(), data));
      expect(photo).toMatchObject({ width: 30, height: 40 });
      expect(asText(photo.bytes)).not.toContain('SECRET');
      expect(photo.bytes[20]).toBe(0x08);
    }
  });

  it('refuses an animation', () => {
    expect(problem(webpFile(webpExtended(0x02), webpLossy()))).toBe('animation');
    expect(problem(webpFile(webpExtended(0), webpChunk('ANMF', webpLossy())))).toBe('animation');
  });

  it('refuses a file that breaks off or does not fit together', () => {
    const file = webpFile(webpLossy());
    for (let length = 12; length < file.length; length++)
      expect(problem(file.subarray(0, length)), `${length} bytes`).toBe('damaged');
    expect(problem(webpFile())).toBe('damaged');
    expect(problem(webpFile(webpLossy(), webpLossy()))).toBe('damaged');
    // The size that a decoder reads first is another one than that of the picture.
    expect(problem(webpFile(webpExtended(0, 41, 30), webpLossy()))).toBe('damaged');
    expect(problem(webpFile(webpLossy(), webpExtended(0)))).toBe('damaged');
  });
});
