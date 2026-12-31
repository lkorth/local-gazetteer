import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { drawIcons } from '../scripts/draw-icons.js';
import { ICON_FILES, MAX_ICON_BYTES, buildIcons } from '../src/index.js';

const hash = (content: string) => `len${content.length}`;
const shipped = (name: string) => readFileSync(new URL(`../src/icons/${name}`, import.meta.url));

const root = mkdtempSync(path.join(tmpdir(), 'icons-'));
afterAll(() => rmSync(root, { recursive: true }));

let folders = 0;
/** A theme folder of an instance with these files. Null copies the engine's file. */
function folder(files: Record<string, string | Buffer | null>): URL {
  const dir = path.join(root, String(folders++));
  mkdirSync(dir);
  for (const [name, content] of Object.entries(files))
    if (content === null)
      copyFileSync(new URL(`../src/icons/${name}`, import.meta.url), path.join(dir, name));
    else writeFileSync(path.join(dir, name), content);
  return pathToFileURL(`${dir}/`);
}

const all = { 'favicon.svg': null, 'apple-touch-icon.png': null, 'favicon.ico': null };
const svg = (attributes: string) => `<svg ${attributes}></svg>`;
const NS = 'xmlns="http://www.w3.org/2000/svg"';

/** The message of the build with one file of the instance replaced. */
const problem = (files: Record<string, string | Buffer>) => () =>
  buildIcons(hash, folder({ ...all, ...files }));

describe('buildIcons', () => {
  it('gives the icons of the engine without a folder, or without any of them in it', () => {
    const icons = buildIcons(hash);
    expect(icons.source).toBe('engine');
    expect(icons.svg.file).toBe(`icon-${hash(String(shipped('favicon.svg')))}.svg`);
    expect(icons.appleTouch.file).toMatch(/^apple-touch-icon-len\d+\.png$/);
    expect(icons.ico).toEqual(shipped('favicon.ico'));
    expect(buildIcons(hash, pathToFileURL(`${root}/gone/`))).toEqual(icons);
    expect(buildIcons(hash, folder({ 'theme.css': '' }))).toEqual(icons);
  });

  it('gives the icons of the instance if it has all of them', () => {
    const own = `<?xml version="1.0"?>\n<!-- <svg> -->\n<svg ${NS} viewBox="0, 0, 64, 64"/>`;
    const icons = buildIcons(hash, folder({ ...all, 'favicon.svg': own }));
    expect(icons.source).toBe('instance');
    expect(String(icons.svg.content)).toBe(own);
  });

  it.each(ICON_FILES)('refuses a folder with only %s', (name) => {
    const build = () => buildIcons(hash, folder({ [name]: null }));
    for (const other of ICON_FILES.filter((n) => n !== name))
      expect(build).toThrow(`${other} is missing from`);
    expect(build).toThrow('add all of favicon.svg, apple-touch-icon.png, favicon.ico, or none');
  });

  it.each([
    [
      'a doctype with an internal subset',
      `<?xml version="1.0"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
  <!-- Entities of a drawing program: ] > -->
  <!ENTITY ns_svg "http://www.w3.org/2000/svg">
  <!ENTITY st0 "fill:#000;">
]>
${svg(`${NS} viewBox="0 0 1 1"`)}`,
    ],
    [
      'comments and declarations around a doctype with quotes',
      `\uFEFF <!-- a --><!DOCTYPE svg SYSTEM 'a > [ "b' [ <!ENTITY a "]>"> ] >
<!-- ?> --><?x --> ?>\n${svg(`${NS} viewBox="0 0 1 1"`)}`,
    ],
    [
      'a single quote in the comments and instructions of a doctype',
      `<!DOCTYPE svg [ <!-- it's --><?app don't ]> ?><!-- a --> ]>${svg(`${NS} viewBox="0 0 1 1"`)}`,
    ],
    [
      'the start of a comment and of an instruction in quotes in a doctype',
      `<!DOCTYPE svg SYSTEM "<!-- <?" [ <!ENTITY a "<?"> ]>${svg(`${NS} viewBox="0 0 1 1"`)}`,
    ],
    ['a > in an attribute', svg(`data-name="a > b" ${NS} viewBox="0 0 1 1"`)],
    ['a viewBox with commas', svg(`${NS} viewBox=" -1, -1,2 , 2 "`)],
  ])('takes an SVG with %s', (_name, content) => {
    expect(problem({ 'favicon.svg': content })).not.toThrow();
  });

  it.each([
    '32 32',
    '0 0 32 32 32',
    'a b 32 32',
    '0 Infinity 32 32',
    ',0 32 32',
    '0 0 0 0',
    '0 0 -32 -32',
    '0 0 Infinity Infinity',
  ])('refuses the viewBox "%s"', (viewBox) => {
    expect(problem({ 'favicon.svg': svg(`${NS} viewBox="${viewBox}"`) })).toThrow(
      'needs a square viewBox',
    );
  });

  it('does not take an attribute from inside the value of another one', () => {
    expect(problem({ 'favicon.svg': svg(`${NS} id='viewBox="0 0 1 1"'`) })).toThrow(
      'needs a square viewBox',
    );
  });

  it.each([
    '<!-- a',
    '<!-->',
    '<!-- a -- >',
    '<?xml version="1.0">',
    '<!DOCTYPE svg',
    '<!DOCTYPE svg "a>',
    '<!DOCTYPE svg [ <!-- a ]>',
    '<!DOCTYPE svg [ <!ENTITY a "b> ]>',
    '<!DOCTYPE svg [ >',
    '<!-- a -->text',
    '<!--->',
    '<?>',
    '<!DOCTYPE svg [ <?x ]>',
    '<<!-- -->',
  ])('refuses an SVG after %s', (start) => {
    const content = start + svg(`${NS} viewBox="0 0 1 1"`);
    expect(problem({ 'favicon.svg': content })).toThrow('favicon.svg is not an SVG file');
  });

  it.each([
    ['comments in an unclosed doctype', `<!DOCTYPE[${'<!---->'.repeat(100_000)}`],
    ['unclosed declarations', '<?'.repeat(1_000_000)],
    ['unclosed comments', '<!--'.repeat(1_000_000)],
    ['unclosed doctypes', '<!DOCTYPE'.repeat(1_000_000)],
    ['comments before no root element', '<!---->'.repeat(100_000)],
  ])('refuses a file of %s without a long wait', (_name, content) => {
    expect(problem({ 'favicon.svg': content })).toThrow('favicon.svg is not an SVG file');
  });

  it.each([
    ['text', 'is not an SVG file'],
    [svg('viewBox="0 0 1 1"'), 'needs xmlns='],
    [svg(NS), 'needs a square viewBox'],
    [svg(`${NS} viewBox="0 0 32 16"`), 'needs a square viewBox'],
  ])('refuses the SVG %s', (content, message) => {
    expect(problem({ 'favicon.svg': content })).toThrow(`favicon.svg ${message}`);
  });

  it('refuses a file for Apple devices that is not a PNG of the right size', () => {
    const png = shipped('apple-touch-icon.png');
    expect(problem({ 'apple-touch-icon.png': 'GIF89a' })).toThrow('is not a PNG file');
    const small = Buffer.from(png);
    small.writeUInt32BE(32, 16);
    expect(problem({ 'apple-touch-icon.png': small })).toThrow(
      'apple-touch-icon.png is 32 by 180 pixels, and it must be 180 by 180',
    );
  });

  it('refuses a favicon.ico that is not an ICO, is cut off or has no picture of 32 pixels', () => {
    const ico = shipped('favicon.ico');
    const notIco = 'favicon.ico is not an ICO file';
    expect(problem({ 'favicon.ico': shipped('apple-touch-icon.png') })).toThrow(notIco);
    expect(problem({ 'favicon.ico': Buffer.from([0, 0, 1, 0, 0, 0]) })).toThrow(notIco);
    expect(problem({ 'favicon.ico': ico.subarray(0, 20) })).toThrow(notIco);
    expect(problem({ 'favicon.ico': ico.subarray(0, ico.length - 1) })).toThrow(notIco);
    const without32 = Buffer.from(ico);
    without32.set([64, 64], 6 + 16);
    expect(problem({ 'favicon.ico': without32 })).toThrow('needs a picture of 32 by 32 pixels');
  });

  it.each([
    ['has no bytes', 8, 0],
    ['starts in the header', 12, 0],
    ['starts in the directory', 12, 6 + 16 * 3 - 1],
  ])('refuses a favicon.ico with a picture that %s', (_name, field, value) => {
    const ico = Buffer.from(shipped('favicon.ico'));
    ico.writeUInt32LE(value, 6 + field);
    expect(problem({ 'favicon.ico': ico })).toThrow('favicon.ico is not an ICO file');
  });

  it('refuses a heavy file, and names every problem', () => {
    const build = problem({
      'favicon.svg': svg(`${NS} viewBox="0 0 1 1" id="${'x'.repeat(MAX_ICON_BYTES)}"`),
      'favicon.ico': 'x',
    });
    expect(build).toThrow('favicon.svg has 101 KB, and an icon can have at most 100 KB');
    expect(build).toThrow('favicon.ico is not an ICO file');
  });
});

describe('the default icons', () => {
  /** The pixels of each PNG in a file, which do not depend on the version of zlib. */
  function pixels(file: Buffer): Buffer[] {
    const found: Buffer[] = [];
    for (let at = file.indexOf('IDAT'); at >= 0; at = file.indexOf('IDAT', at + 4))
      found.push(inflateSync(file.subarray(at + 4, at + 4 + file.readUInt32BE(at - 4))));
    return found;
  }

  it('are what the drawing script makes', () => {
    const drawn = drawIcons();
    expect(Object.keys(drawn).sort()).toEqual([...ICON_FILES].sort());
    expect(String(drawn['favicon.svg'])).toBe(String(shipped('favicon.svg')));
    for (const name of ['apple-touch-icon.png', 'favicon.ico'])
      // `Buffer.equals`, because `toEqual` compares a large buffer byte by byte, and slowly.
      expect(
        Buffer.concat(pixels(drawn[name] ?? Buffer.alloc(0))).equals(
          Buffer.concat(pixels(shipped(name))),
        ),
        name,
      ).toBe(true);
  });
});
