/**
 * Draws the default icons of src/icons: a map marker on a green tile, in the colors of Survey.
 * The SVG and the pixels of the other two come from the same shapes. Run it after a change:
 *
 *   node packages/theme-default/scripts/draw-icons.ts
 */
import { writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

/** The side of the square that the shapes are drawn in. */
const SIDE = 32;
const CORNER = 7;
/** The marker: a circle for the head, a point below it, and a round hole in the head. */
const HEAD = { x: 16, y: 13, r: 10 };
const HOLE = 4;
const TIP = 29;
/** Where the sides of the marker leave the circle. */
const COS = HEAD.r / (TIP - HEAD.y);
const SIDE_X = HEAD.r * Math.sqrt(1 - COS * COS);
const SIDE_Y = HEAD.y + HEAD.r * COS;

const GREEN = [0x18, 0x5a, 0x4a] as const;
const WHITE = [0xff, 0xff, 0xff] as const;

const round = (n: number) => Math.round(n * 100) / 100;
const hex = (color: readonly number[]) =>
  `#${color.map((c) => c.toString(16).padStart(2, '0')).join('')}`;

/** A dark tab gets the lighter green of Survey in dark mode, with a dark marker. */
function svg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIDE} ${SIDE}">
<style>.tile{fill:${hex(GREEN)}}.marker{fill:${hex(WHITE)}}@media (prefers-color-scheme:dark){.tile{fill:#6cc4a8}.marker{fill:#111714}}</style>
<rect class="tile" width="${SIDE}" height="${SIDE}" rx="${CORNER}"/>
<path class="marker" fill-rule="evenodd" d="M${HEAD.x} ${TIP}L${round(HEAD.x - SIDE_X)} ${round(SIDE_Y)}A${HEAD.r} ${HEAD.r} 0 1 1 ${round(HEAD.x + SIDE_X)} ${round(SIDE_Y)}ZM${HEAD.x - HOLE} ${HEAD.y}a${HOLE} ${HOLE} 0 1 0 ${2 * HOLE} 0a${HOLE} ${HOLE} 0 1 0 -${2 * HOLE} 0Z"/>
</svg>
`;
}

function inMarker(x: number, y: number): boolean {
  // Squares of distances, because Math.hypot is slow for this many samples.
  const fromHead = (x - HEAD.x) ** 2 + (y - HEAD.y) ** 2;
  if (fromHead <= HOLE ** 2) return false;
  if (fromHead <= HEAD.r ** 2) return true;
  if (y < SIDE_Y || y > TIP) return false;
  return Math.abs(x - HEAD.x) <= (SIDE_X * (TIP - y)) / (TIP - SIDE_Y);
}

function inTile(x: number, y: number, corner: number): boolean {
  const dx = Math.max(corner - x, x - (SIDE - corner), 0);
  const dy = Math.max(corner - y, y - (SIDE - corner), 0);
  return dx * dx + dy * dy <= corner * corner;
}

/** RGBA pixels, smoothed with several samples in each. `scale` shrinks the marker. */
function pixels(size: number, corner: number, scale = 1): Buffer {
  const samples = 8;
  const out = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++)
    for (let px = 0; px < size; px++) {
      let inside = 0;
      let white = 0;
      for (let sy = 0; sy < samples; sy++)
        for (let sx = 0; sx < samples; sx++) {
          const x = ((px + (sx + 0.5) / samples) / size) * SIDE;
          const y = ((py + (sy + 0.5) / samples) / size) * SIDE;
          if (!inTile(x, y, corner)) continue;
          inside++;
          const middle = SIDE / 2;
          if (inMarker(middle + (x - middle) / scale, middle + (y - middle) / scale)) white++;
        }
      const at = (py * size + px) * 4;
      const share = inside ? white / inside : 0;
      GREEN.forEach((green, i) => {
        out[at + i] = Math.round(green + ((WHITE[i] ?? 0) - green) * share);
      });
      out[at + 3] = Math.round((inside / samples ** 2) * 255);
    }
  return out;
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), out.length - 4);
  return out;
}

/** A PNG of RGBA pixels. Without `alpha`, the file has no transparency. */
function png(size: number, rgba: Buffer, alpha: boolean): Buffer {
  const channels = alpha ? 4 : 3;
  // Each row starts with its filter, which is 0 for none.
  const rows = Buffer.alloc(size * (size * channels + 1));
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const from = (y * size + x) * 4;
      rgba.copy(rows, y * (size * channels + 1) + 1 + x * channels, from, from + channels);
    }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, alpha ? 6 : 2], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** An ICO file that holds one PNG for each size. */
function ico(sizes: number[]): Buffer {
  const images = sizes.map((size) => png(size, pixels(size, CORNER), true));
  const directory = Buffer.alloc(6 + 16 * sizes.length);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(sizes.length, 4);
  let offset = directory.length;
  images.forEach((image, i) => {
    const at = 6 + 16 * i;
    directory.set([sizes[i] ?? 0, sizes[i] ?? 0], at);
    directory.writeUInt16LE(1, at + 4);
    directory.writeUInt16LE(32, at + 6);
    directory.writeUInt32LE(image.length, at + 8);
    directory.writeUInt32LE(offset, at + 12);
    offset += image.length;
  });
  return Buffer.concat([directory, ...images]);
}

/** The default icons by file name. */
export function drawIcons(): Record<string, Buffer> {
  return {
    'favicon.svg': Buffer.from(svg()),
    // iOS rounds the corners itself and shows transparency as black, so the tile is square.
    'apple-touch-icon.png': png(180, pixels(180, 0, 0.85), false),
    'favicon.ico': ico([16, 32, 48]),
  };
}

if (import.meta.main)
  for (const [name, content] of Object.entries(drawIcons()))
    writeFileSync(new URL(`../src/icons/${name}`, import.meta.url), content);
