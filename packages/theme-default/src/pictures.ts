/** Reads the size of the pictures that an instance supplies: its icons and its logo. */

export interface Size {
  width: number;
  height: number;
}

/**
 * The size of the viewBox of an SVG file, or null if it has no usable one. Returns the problem as
 * text if the file cannot be a picture at all.
 */
export function svgViewBox(content: Buffer): Size | null | string {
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
  const [, , width = 0, height = 0] = box.map(Number);
  const isBox = box.length === 4 && box.every((n) => n !== '' && Number.isFinite(Number(n)));
  return isBox && width > 0 && height > 0 ? { width, height } : null;
}

const PNG_SIGNATURE = '89504e470d0a1a0a';

/** The size of a PNG file in pixels, or null if it is not one. */
export function pngSize(content: Buffer): Size | null {
  // The first chunk holds the width and the height.
  if (content.length < 24 || content.toString('hex', 0, 8) !== PNG_SIGNATURE) return null;
  return { width: content.readUInt32BE(16), height: content.readUInt32BE(20) };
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
