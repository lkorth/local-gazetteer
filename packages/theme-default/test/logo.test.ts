import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import type { LogoConfig } from '../src/index.js';
import { MAX_LOGO_BYTES, buildTheme } from '../src/index.js';

const hash = (content: string) => `len${content.length}`;
const fixture = (name: string) => new URL(`./logos/${name}`, import.meta.url);

const root = mkdtempSync(path.join(tmpdir(), 'logo-'));
afterAll(() => rmSync(root, { recursive: true }));

function file(name: string, content: string | Buffer): URL {
  const target = path.join(root, name);
  writeFileSync(target, content);
  return pathToFileURL(target);
}

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const svg = (name: string, viewBox: string) => file(name, `<svg ${NS} viewBox="${viewBox}"/>`);

/** The start of a PNG file, which holds its size. */
function png(name: string, width: number, height: number): URL {
  const content = Buffer.alloc(24);
  content.write('89504e470d0a1a0a', 'hex');
  content.writeUInt32BE(width, 16);
  content.writeUInt32BE(height, 20);
  return file(name, content);
}

const build = (logo: LogoConfig) => buildTheme(hash, { base: 'survey', logo });

describe('the logo of a theme', () => {
  it('is left out of a theme without one', () => {
    expect(buildTheme(hash)).not.toHaveProperty('logo');
  });

  it('gets a hashed name and the proportions of its viewBox', () => {
    const theme = build({ file: fixture('mill.svg') });
    const content = readFileSync(fixture('mill.svg'));
    const name = `logo-${hash(content.toString('latin1'))}.svg`;
    expect(theme.logo).toEqual({
      src: `/assets/${name}`,
      width: 100,
      height: 100,
      replacesName: false,
    });
    expect(theme.files).toContainEqual({ file: name, content });
    // The logo is no part of the stylesheet, so it does not change its name.
    expect(theme.stylesheet).toEqual(buildTheme(hash).stylesheet);
  });

  it('takes a wide logo in place of the name, with a second one for dark mode', () => {
    const theme = build({
      file: fixture('name.svg'),
      darkFile: fixture('name-dark.svg'),
      replacesName: true,
    });
    expect(theme.logo).toMatchObject({ width: 391, height: 100, replacesName: true });
    expect(theme.logo?.src).toMatch(/^\/assets\/logo-len\d+\.svg$/);
    expect(theme.logo?.dark).toMatch(/^\/assets\/logo-dark-len\d+\.svg$/);
    expect(theme.files.filter((f) => f.file.startsWith('logo-'))).toHaveLength(2);
  });

  it('takes a PNG file, also one with the proportions of a dark SVG', () => {
    const theme = build({ file: png('a.png', 300, 101), darkFile: svg('b.svg', '0 0 3 1') });
    expect(theme.logo).toMatchObject({ width: 297, height: 100 });
  });

  it.each<[string, () => URL, string]>([
    ['another format', () => file('a.jpg', 'x'), 'must be an .svg or .png file'],
    ['a missing file', () => pathToFileURL(path.join(root, 'gone.svg')), 'does not exist'],
    ['a large file', () => file('big.svg', 'x'.repeat(MAX_LOGO_BYTES + 1)), 'has 101 KB'],
    ['text that is not an SVG', () => file('c.svg', '<p>'), 'is not an SVG file'],
    ['an SVG without a namespace', () => file('d.svg', '<svg viewBox="0 0 1 1"/>'), 'needs xmlns'],
    ['an SVG without a viewBox', () => file('e.svg', `<svg ${NS}/>`), 'needs a viewBox'],
    ['an empty viewBox', () => svg('f.svg', '0 0 0 10'), 'needs a viewBox'],
    ['text that is not a PNG', () => file('g.png', 'x'.repeat(30)), 'is not a PNG file'],
    ['a PNG without a size', () => png('h.png', 0, 10), 'is not a PNG file'],
  ])('refuses %s', (_, make, message) => {
    expect(() => build({ file: make() })).toThrow(message);
  });

  it('refuses a dark logo with other proportions, or with a problem of its own', () => {
    const light = svg('light.svg', '0 0 4 1');
    expect(() => build({ file: light, darkFile: svg('square.svg', '0 0 1 1') })).toThrow(
      'the same proportions',
    );
    expect(() => build({ file: light, darkFile: file('bad.svg', 'x') })).toThrow(
      '"bad.svg" is not an SVG file',
    );
  });
});
