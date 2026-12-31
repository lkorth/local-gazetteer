import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import type { ThemeName } from '../src/index.js';
import {
  MAX_FONT_BYTES,
  THEMES,
  buildTheme,
  defineTheme,
  themeStylesheetPath,
} from '../src/index.js';

const css = readFileSync(themeStylesheetPath, 'utf8');
const hash = (content: string) => `len${content.length}`;

const dir = mkdtempSync(path.join(tmpdir(), 'theme-'));
afterAll(() => rmSync(dir, { recursive: true }));

/** Writes a file of an instance and returns its URL. */
function instanceFile(name: string, content: string | Buffer): URL {
  writeFileSync(path.join(dir, name), content);
  return pathToFileURL(path.join(dir, name));
}

describe('theme.css', () => {
  it('sets every color for light and for dark', () => {
    const colors = (start: number) => {
      const open = css.indexOf(':root {', start);
      const block = css.slice(open, css.indexOf('}', open));
      return [...block.matchAll(/(--color-[a-z-]+): #[0-9a-f]{6};/g)].map((m) => m[1]).sort();
    };
    expect(colors(0).length).toBeGreaterThan(0);
    expect(colors(css.indexOf('@media (prefers-color-scheme: dark)'))).toEqual(colors(0));
  });

  it('takes colors only from the properties', () => {
    const rules = css.slice(css.indexOf('*,\n*::before'));
    expect(rules.match(/#[0-9a-f]{3,8}\b(?=[;, )])|rgb\(|hsl\(/gi)).toBeNull();
  });
});

describe('buildTheme', () => {
  it.each(THEMES)('builds %s, which keeps every rule', (base) => {
    const { stylesheet, files } = buildTheme(hash, { base });
    expect(stylesheet.file).toBe(`theme-${hash(String(stylesheet.content))}.css`);
    expect(files.length).toBeGreaterThan(0);
    for (const { file, content } of files) {
      expect(file).toMatch(/^font-[a-z-]+-latin-len\d+\.woff2$/);
      expect(stylesheet.content).toContain(`url('/assets/${file}')`);
      expect(content.length).toBeLessThanOrEqual(MAX_FONT_BYTES);
    }
    expect(stylesheet.content).not.toContain('./fonts/');
  });

  it('uses Survey without a theme, and gives each theme its own stylesheet', () => {
    expect(buildTheme(hash)).toEqual(buildTheme(hash, defineTheme({ base: 'survey' })));
    const sheets = THEMES.map((base) => String(buildTheme(hash, { base }).stylesheet.content));
    expect(new Set(sheets).size).toBe(THEMES.length);
    for (const sheet of sheets) expect(sheet.startsWith(css.slice(0, 40))).toBe(true);
  });

  it('takes the theme color from the header, in light and in dark', () => {
    expect(buildTheme(hash).themeColor).toEqual({ light: '#ffffff', dark: '#1a221e' });
    expect(buildTheme(hash, { base: 'timetable' }).themeColor).toEqual({
      light: '#0a3a69',
      dark: '#0f2f52',
    });
    const stylesheet = instanceFile(
      'header.css',
      `:root { --color-header: var(--color-bg); --color-bg: #f0f0f0; }
       @media (prefers-color-scheme: dark) { :root { --color-bg: #101010; } }`,
    );
    expect(buildTheme(hash, { base: 'survey', stylesheet }).themeColor).toEqual({
      light: '#f0f0f0',
      dark: '#101010',
    });
  });

  it('refuses a theme that does not exist, and names the others', () => {
    expect(() => buildTheme(hash, { base: 'sepia' as ThemeName })).toThrow(
      'There is no theme "sepia". The themes are survey, timetable,',
    );
  });

  it('has the license of every font next to it', () => {
    const fonts = readdirSync(new URL('../src/fonts/', import.meta.url));
    for (const font of fonts.filter((f) => f.endsWith('.woff2')))
      expect(fonts).toContain(font.replace(/-latin\.woff2$/, '-LICENSE.txt'));
  });
});

describe('the stylesheet of an instance', () => {
  it('comes last, and its files get hashed names', () => {
    instanceFile('Old Map.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
    instanceFile('sign.woff2', Buffer.alloc(100));
    const stylesheet = instanceFile(
      'theme.css',
      `@font-face { font-family: Sign; src: url(./sign.woff2) format('woff2'); }
       .site-footer { background-image: url("./Old Map.svg"); }`,
    );
    const built = buildTheme(hash, { base: 'timetable', stylesheet });
    const content = String(built.stylesheet.content);
    expect(content).toMatch(/url\('\/assets\/font-sign-len100\.woff2'\)/);
    expect(content).toMatch(/url\('\/assets\/theme-old-map-len\d+\.svg'\)/);
    expect(content.indexOf('font-sign')).toBeGreaterThan(content.indexOf('Archivo Narrow'));
    expect(built.files.map((f) => f.file)).toContain('font-sign-len100.woff2');
  });

  it('refuses an address with a bracket and no quotes', () => {
    const stylesheet = instanceFile('bracket.css', '.a { background-image: url(./a(1).svg); }');
    expect(() => buildTheme(hash, { base: 'survey', stylesheet })).toThrow(
      'bracket.css:1: the address that starts with "./a" has a bracket, so put quotes around it',
    );
  });

  it.each([
    ['many unclosed url(', 'url(./'.repeat(100_000)],
    ['many spaces after url(', `url(./${' '.repeat(300_000)}`],
  ])('does not take long to build with %s in a comment', (_, text) => {
    const stylesheet = instanceFile('long.css', `/* ${text} */`);
    expect(() => buildTheme(hash, { base: 'survey', stylesheet })).not.toThrow();
  });

  it('stops the build with every problem', () => {
    instanceFile('heavy.woff2', Buffer.alloc(MAX_FONT_BYTES + 1));
    instanceFile('font.ttf', 'x');
    const stylesheet = instanceFile(
      'bad.css',
      `@font-face { font-family: A; src: url('./heavy.woff2'); }
       @font-face { font-family: B; src: url('./gone.woff2'); }
       @font-face { font-family: C; src: url('./font.ttf'); }
       a { color: #123456; }`,
    );
    let message = '';
    try {
      buildTheme(hash, { base: 'survey', stylesheet });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain('The theme is not valid:\n- bad.css:4: color has a color of its own');
    expect(message).toContain('"./heavy.woff2" has 41 KB, and a font can have at most 40 KB');
    expect(message).toContain('"./gone.woff2" does not exist');
    expect(message).toContain('"./font.ttf" must be one of .woff2,');
  });
});

describe('the guide', () => {
  const guide = readFileSync(new URL('../../../docs/themes.md', import.meta.url), 'utf8');

  it('has a starter stylesheet that keeps every rule, on every built-in theme', () => {
    const starter = /```css\n(\/\* theme\/theme\.css[\s\S]*?)```/.exec(guide)?.[1] ?? '';
    expect(starter).toContain('prefers-color-scheme: dark');
    const stylesheet = instanceFile('starter.css', starter);
    for (const base of THEMES) expect(() => buildTheme(hash, { base, stylesheet })).not.toThrow();
  });

  it('names every theme, and every property that a theme can set', () => {
    for (const theme of THEMES) expect(guide).toContain(`\`${theme}\``);
    for (const [, name = ''] of css.matchAll(/^ {2}(--[a-z-]+):/gm))
      expect(guide, name).toContain(`\`${name}\``);
  });
});
