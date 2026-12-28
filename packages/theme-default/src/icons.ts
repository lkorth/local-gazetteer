import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ThemeFile } from './index.js';

/**
 * The icons of a site. An instance replaces them with files of these names, all of them or
 * none, so that a site never shows its own mark in one place and the engine's in another.
 */
export const ICON_FILES = ['favicon.svg', 'apple-touch-icon.png', 'favicon.ico'] as const;

/** The largest icon file, in bytes. */
export const MAX_ICON_BYTES = 100 * 1024;

const APPLE_TOUCH_SIZE = 180;

/** The folder with the engine's own icons. */
const defaultFolder = fileURLToPath(new URL('./icons/', import.meta.url).href);

export interface BuiltIcons {
  svg: ThemeFile;
  appleTouch: ThemeFile;
  /** Served as /favicon.ico. Browsers ask for that name, so it has no hash. */
  ico: Buffer;
  source: 'engine' | 'instance';
}

/**
 * The icons for the asset build of an instance, from its `folder` if the icons are there, and
 * from the engine otherwise. Throws if the folder has only some of the icons, or one of them
 * is not what its name says, with every problem in the message.
 */
export function buildIcons(hash: (content: string) => string, folder?: URL): BuiltIcons {
  const own = folder ? fileURLToPath(folder.href) : undefined;
  const missing = ICON_FILES.filter((name) => !own || !existsSync(path.join(own, name)));
  const source = missing.length === ICON_FILES.length ? 'engine' : 'instance';
  const from = source === 'instance' && own ? own : defaultFolder;
  const problems: string[] = [];
  const read = (name: (typeof ICON_FILES)[number]): Buffer => {
    const problem = (text: string) => problems.push(`${name} ${text}`);
    let content: Buffer;
    try {
      content = readFileSync(path.join(from, name));
    } catch {
      problem(`is missing from ${from}: add all of ${ICON_FILES.join(', ')}, or none of them`);
      return Buffer.alloc(0);
    }
    if (content.length > MAX_ICON_BYTES)
      problem(
        `has ${Math.ceil(content.length / 1024)} KB, and an icon can have at most ${MAX_ICON_BYTES / 1024} KB`,
      );
    const wrong = FORMATS[name](content);
    if (wrong) problem(wrong);
    return content;
  };
  const [svg, appleTouch, ico] = [
    read('favicon.svg'),
    read('apple-touch-icon.png'),
    read('favicon.ico'),
  ];
  if (problems.length) throw new Error(`The icons are not valid:\n- ${problems.join('\n- ')}`);
  const hashed = (name: string, ext: string, content: Buffer): ThemeFile => ({
    file: `${name}-${hash(content.toString('latin1'))}.${ext}`,
    content,
  });
  return {
    svg: hashed('icon', 'svg', svg),
    appleTouch: hashed('apple-touch-icon', 'png', appleTouch),
    ico,
    source,
  };
}

/** What is wrong with the content of each icon, or null. */
const FORMATS: Record<(typeof ICON_FILES)[number], (content: Buffer) => string | null> = {
  'favicon.svg': svgProblem,
  'apple-touch-icon.png': pngProblem,
  'favicon.ico': icoProblem,
};

function svgProblem(content: Buffer): string | null {
  const text = content.toString('utf8');
  const root = SVG_ROOT.exec(text.slice(preambleEnd(text)))?.[1];
  if (root === undefined) return 'is not an SVG file';
  const attributes = new Map(
    [...root.matchAll(ATTRIBUTE)].map(([, name = '', double, single]) => [
      name,
      double ?? single ?? '',
    ]),
  );
  // Without the namespace, a browser does not draw a file as a picture.
  if (attributes.get('xmlns') !== 'http://www.w3.org/2000/svg')
    return 'needs xmlns="http://www.w3.org/2000/svg" on its <svg> element';
  const box = (attributes.get('viewBox') ?? '').trim().split(/\s*,\s*|\s+/);
  const [, , width = 0, height] = box.map(Number);
  const isBox = box.length === 4 && box.every((n) => n !== '' && Number.isFinite(Number(n)));
  if (!isBox || width <= 0 || width !== height)
    return 'needs a square viewBox, such as "0 0 32 32"';
  return null;
}

/**
 * Where the part before the root element ends: white space, declarations, comments and a
 * doctype. It stops at a part that is not closed. This reads the text once from start to end,
 * because a pattern for all of it can take exponential time.
 */
function preambleEnd(text: string): number {
  let at = 0;
  for (;;) {
    while (/\s/.test(text.charAt(at))) at++;
    let end = -1;
    if (text.startsWith('<?', at)) end = endOf('?>', text, at + 2);
    else if (text.startsWith('<!--', at)) end = endOf('-->', text, at + 4);
    else if (text.startsWith('<!DOCTYPE', at)) end = doctypeEnd(text, at);
    if (end === -1) return at;
    at = end;
  }
}

/**
 * Where the doctype that starts at `start` ends, or -1 if it is not closed. A doctype can have
 * declarations of its own between brackets, which some drawing programs write. A `>` or a
 * bracket inside quotes does not count. Between the brackets, neither does one inside a
 * comment or a `<?...?>`.
 */
function doctypeEnd(text: string, start: number): number {
  let inBrackets = false;
  let at = start;
  while (at !== -1 && at < text.length) {
    const char = text.charAt(at);
    if (char === '"' || char === "'") at = endOf(char, text, at + 1);
    else if (inBrackets && text.startsWith('<!--', at)) at = endOf('-->', text, at + 4);
    else if (inBrackets && text.startsWith('<?', at)) at = endOf('?>', text, at + 2);
    else if (!inBrackets && char === '>') return at + 1;
    else {
      if (char === '[') inBrackets = true;
      if (char === ']') inBrackets = false;
      at++;
    }
  }
  return -1;
}

/** The position after the next `mark`, looking from `from`, or -1 if there is none. */
function endOf(mark: string, text: string, from: number): number {
  const at = text.indexOf(mark, from);
  return at === -1 ? -1 : at + mark.length;
}

/** The `<svg>` tag with its attributes. A value can hold a `>`. */
const SVG_ROOT = /^\s*<svg((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*\/?>/;

const ATTRIBUTE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

const PNG_SIGNATURE = '89504e470d0a1a0a';

function pngProblem(content: Buffer): string | null {
  // The first chunk holds the width and the height.
  if (content.length < 24 || content.toString('hex', 0, 8) !== PNG_SIGNATURE)
    return 'is not a PNG file';
  const [width, height] = [content.readUInt32BE(16), content.readUInt32BE(20)];
  if (width !== APPLE_TOUCH_SIZE || height !== APPLE_TOUCH_SIZE)
    return `is ${width} by ${height} pixels, and it must be ${APPLE_TOUCH_SIZE} by ${APPLE_TOUCH_SIZE}`;
  return null;
}

function icoProblem(content: Buffer): string | null {
  const notIco = 'is not an ICO file';
  // A header, then an entry of 16 bytes for each picture in the file.
  if (content.length < 6 || content.readUInt32LE(0) !== 0x00010000) return notIco;
  const count = content.readUInt16LE(4);
  if (count === 0 || content.length < 6 + 16 * count) return notIco;
  const end = 6 + 16 * count;
  let has32 = false;
  for (let at = 6; at < end; at += 16) {
    const [size, offset] = [content.readUInt32LE(at + 8), content.readUInt32LE(at + 12)];
    if (size === 0 || offset < end || offset + size > content.length) return notIco;
    has32 ||= content[at] === 32 && content[at + 1] === 32;
  }
  return has32 ? null : 'needs a picture of 32 by 32 pixels';
}
