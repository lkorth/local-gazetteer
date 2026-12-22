import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildTheme, themeStylesheetPath } from '../src/index.js';

const css = readFileSync(themeStylesheetPath, 'utf8');

/** The color properties of the first `:root` block after `start`. */
function colorsAfter(start: number): Map<string, string> {
  const open = css.indexOf(':root {', start);
  const block = css.slice(open, css.indexOf('}', open));
  return new Map(
    [...block.matchAll(/(--color-[a-z-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!]),
  );
}

const light = colorsAfter(0);
const dark = colorsAfter(css.indexOf('@media (prefers-color-scheme: dark)'));

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x! + 0.05) / (y! + 0.05);
}

const PAIRS: [text: string, background: string, minimum: number][] = [
  ...['bg', 'surface', 'sunk', 'added', 'removed', 'warning', 'accent-tint', 'change-tint'].map(
    (background): [string, string, number] => ['text', background, 7],
  ),
  ...['muted', 'accent', 'accent-strong', 'missing'].flatMap((text): [string, string, number][] => [
    [text, 'bg', 7],
    [text, 'surface', 7],
  ]),
  // Colored text on its own tint.
  ['accent', 'accent-tint', 5.9],
  ['change', 'change-tint', 5.9],
  ['missing', 'missing-tint', 5.9],
  ['caution', 'warning', 5.9],
  // Edges of controls, and the focus ring.
  ['control', 'bg', 3],
  ['control', 'surface', 3],
  ['focus', 'bg', 3],
  ['focus', 'surface', 3],
];

describe('theme.css', () => {
  it('sets every color for light and for dark', () => {
    expect(light.size).toBeGreaterThan(0);
    expect([...dark.keys()].sort()).toEqual([...light.keys()].sort());
  });

  it.each(PAIRS)('%s on %s has a contrast of at least %d', (text, background, minimum) => {
    for (const colors of [light, dark]) {
      const [a, b] = [colors.get(`--color-${text}`)!, colors.get(`--color-${background}`)!];
      expect(contrast(a, b)).toBeGreaterThanOrEqual(minimum);
    }
  });

  it('takes colors only from the properties', () => {
    const rules = css.slice(css.indexOf('*,\n*::before'));
    expect(rules.match(/#[0-9a-f]{3,8}\b(?=[;, )])|rgb\(|hsl\(/gi)).toBeNull();
  });

  it('defines every property that it reads', () => {
    const defined = new Set([...css.matchAll(/^\s*(--[a-z-]+):/gm)].map((m) => m[1]));
    for (const [, name] of css.matchAll(/var\((--[a-z-]+)\)/g)) expect(defined).toContain(name);
  });
});

describe('buildTheme', () => {
  const hash = (content: string) => `len${content.length}`;

  it('gives each font a hashed name and points the stylesheet at it', () => {
    const { stylesheet, fonts } = buildTheme(hash);
    expect(fonts).toHaveLength(1);
    expect(fonts[0]!.file).toMatch(/^font-overpass-latin-len\d+\.woff2$/);
    expect(stylesheet.content).toContain(`url('/assets/${fonts[0]!.file}')`);
    expect(stylesheet.content).not.toContain('./fonts/');
    expect(stylesheet.file).toBe(`theme-${hash(String(stylesheet.content))}.css`);
  });

  it('keeps each font at or below 40 KB', () => {
    for (const { content } of buildTheme(hash).fonts)
      expect(content.length).toBeLessThanOrEqual(40 * 1024);
  });
});
