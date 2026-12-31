import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrast } from '../src/check.js';
import { checkTheme, themeStylesheetPath } from '../src/index.js';

const base = { name: 'base.css', css: readFileSync(themeStylesheetPath, 'utf8') };
const check = (css: string) => checkTheme([base, { name: 'theme.css', css }]);
const dark = (css: string) => `@media (prefers-color-scheme: dark) { :root { ${css} } }`;

describe('contrast', () => {
  it('follows WCAG, in either order', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21);
    expect(contrast('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
    expect(contrast('#ffffff', '#767676')).toBe(contrast('#767676', '#ffffff'));
  });
});

describe('checkTheme', () => {
  it('accepts the stylesheet of the engine alone, and no stylesheet at all', () => {
    expect(checkTheme([base])).toEqual([]);
    expect(checkTheme([])).toEqual([]);
  });

  it('accepts new colors for both modes, new sizes and rules that read the properties', () => {
    expect(
      check(`:root { --color-accent: #174d80; --text-body: 1.25rem; --edge: 2px; --radius: 0; }
        ${dark('--color-accent: #8fc0ec;')}
        .site-footer { border-top: var(--edge) solid var(--color-accent); font-size: 1.1rem; }
        .notice { font: 600 max(1em, 16px) / 1.5 var(--font-body); outline: 2px solid var(--color-text); }`),
    ).toEqual([]);
  });

  it('accepts smaller text in the credit of the map, and nowhere else', () => {
    const small = (selector: string, size: string) => check(`${selector} { font-size: ${size}; }`);
    for (const selector of ['.map-credit', '.page-side .map-credit', '.place-map > .map-credit'])
      expect(small(selector, '0.75rem'), selector).toEqual([]);
    expect(small('.map-credit', '11px')).toEqual(['theme.css:1: text must be at least 12px']);
    expect(small('.map-credit', '0.9em')).toEqual(['theme.css:1: text must be at least 12px']);
    for (const selector of [
      '.map-credit, .hint',
      '.map-credit + p',
      '.map-credit a',
      '.map-credits',
      '.no.map-credit',
    ])
      expect(small(selector, '0.75rem'), selector).toEqual([
        'theme.css:1: text must be at least 16px',
      ]);
  });

  it('stops weak contrast in each mode, with the numbers', () => {
    expect(check(`:root { --color-muted: #888888; } ${dark('--color-muted: #adb9b1;')}`)).toEqual([
      'in light mode, --color-muted on --color-bg has a contrast of 3.2 to 1, and it needs 7 to 1',
      'in light mode, --color-muted on --color-surface has a contrast of 3.5 to 1, and it needs 7 to 1',
      'in light mode, --color-muted on --color-accent-tint has a contrast of 2.8 to 1, and it needs 4.5 to 1',
      'in light mode, --color-muted on --color-map-water has a contrast of 2.6 to 1, and it needs 4.5 to 1',
      'in light mode, --color-muted on --color-map-green has a contrast of 2.8 to 1, and it needs 4.5 to 1',
    ]);
    const problems = check(dark('--color-control: #333333;'));
    expect(problems.length).toBeGreaterThan(0);
    for (const problem of problems) expect(problem).toMatch(/^in dark mode, --color-control/);
  });

  it('reads an address with or without quotes, also one with a bracket or a quote in it', () => {
    const addresses = (value: string) =>
      check(`.a { background-image: ${value}; }`).map((p) => /"(.*)" is not a file/.exec(p)?.[1]);
    expect(addresses('url( https://a.example/1.png )')).toEqual(['https://a.example/1.png']);
    expect(addresses(`url( "/a (1).png" ), url('/it\\'s).png')`)).toEqual([
      '/a (1).png',
      "/it\\'s).png",
    ]);
    expect(addresses('url(./a.png), url( "../b (2).png" )')).toEqual([]);
  });

  // Each value here would take minutes with a pattern that tries the same text again and again.
  it.each([
    ['spaces after url(', `.a { content: "url(${' '.repeat(5_000)}x"; }`],
    ['unclosed url(', `.a { background: "${'url('.repeat(50_000)}"; }`],
    ['unclosed quoted url(', `.a { background: "${"url('".repeat(50_000)}"; }`],
    ['digits in a font size', `.a { font-size: ${'1'.repeat(200_000)}; }`],
    ['digits in a size of the engine', `:root { --text-body: ${'1'.repeat(200_000)}; }`],
  ])('does not take long for %s', (_, css) => {
    expect(() => check(css)).not.toThrow();
  });

  it('follows a property that reads another one', () => {
    const problems = check(':root { --color-header: var(--color-accent); }');
    expect(problems).toContain(
      'in light mode, --color-header-link on --color-header has a contrast of 1.0 to 1, and it needs 7 to 1',
    );
  });

  const noColor = (mode: string, name: string) =>
    `in ${mode} mode, ${name} has no color: its var() goes in a circle, or leads to a property with no value`;

  it('stops colors that read each other in a circle', () => {
    expect(
      check(
        ':root { --color-header: var(--color-header-link); --color-header-link: var(--color-header); }',
      ),
    ).toEqual(
      ['light', 'dark'].flatMap((mode) => [
        noColor(mode, '--color-header'),
        noColor(mode, '--color-header-link'),
      ]),
    );
  });

  it('stops a color that only dark mode has', () => {
    expect(
      check(`:root { --color-header: var(--color-brand); } ${dark('--color-brand: #101010;')}`),
    ).toEqual(
      expect.arrayContaining([
        noColor('light', '--color-header'),
        noColor('light', '--color-brand'),
      ]),
    );
  });

  it.each([
    [
      'a light color without its dark one',
      ':root { --color-bg: #fafafa; }',
      '--color-bg has no value for dark mode',
    ],
    [
      'a new color for a meaning',
      `:root { --color-missing: #7a0000; }`,
      '--color-missing has the same meaning on every site, so a theme cannot change it',
    ],
    [
      'a color in another form',
      dark('--color-bg: rgb(0 0 0);'),
      '--color-bg must be a color such as #185a4a, or var() with another --color property',
    ],
    [
      'a color outside the root',
      'main { --color-bg: #ffffff; }',
      'set --color-bg on :root, or on :root in @media (prefers-color-scheme: dark)',
    ],
    [
      'a color for one width',
      '@media (min-width: 60rem) { :root { --color-bg: #ffffff; } }',
      'set --color-bg on :root, or on :root in @media (prefers-color-scheme: dark)',
    ],
    [
      'a color in a rule',
      '.badge { background: #ffffff; }',
      'background has a color of its own: set a --color property, and read it with var()',
    ],
    [
      'a named color in a rule',
      '.badge { border-top: 1px solid black; }',
      'border-top has a color of its own: set a --color property, and read it with var()',
    ],
    ['small text', '.hint { font-size: 0.9rem; }', 'text must be at least 16px'],
    [
      'small text in the short form',
      '.hint { font: 14px / 24px serif; }',
      'text must be at least 16px',
    ],
    ['text smaller than its parent', '.hint { font-size: 0.9em; }', 'text must be at least 16px'],
    [
      'a small text size',
      ':root { --text-small: 0.875rem; }',
      '--text-small must be at least 16px',
    ],
    [
      'a text size below the size of the engine',
      ':root { --text-body: 1rem; }',
      '--text-body can be larger than 1.125rem, but not smaller',
    ],
    [
      'small things to press',
      ':root { --target: 2.5rem; }',
      '--target can be larger than 3rem, but not smaller',
    ],
    [
      'a hidden focus ring',
      'a:focus-visible { outline: none; }',
      'the focus ring must stay: people who use a keyboard need to see where they are',
    ],
    [
      'a focus ring with no width',
      '* { outline-width: 0; }',
      'the focus ring must stay: people who use a keyboard need to see where they are',
    ],
    [
      'a focus ring that nobody sees',
      'a:focus-visible { outline-color: transparent; }',
      'the focus ring must stay: people who use a keyboard need to see where they are',
    ],
    [
      'a font from another site',
      "@font-face { font-family: A; src: url('https://fonts.example/a.woff2'); }",
      '"https://fonts.example/a.woff2" is not a file of the theme: use a path that starts with ./',
    ],
    [
      'a picture inside the stylesheet',
      '.map { background: url(data:image/png;base64,AA==); }',
      '"data:image/png;base64,AA==" is not a file of the theme: use a path that starts with ./',
    ],
    [
      'another stylesheet',
      "@import './more.css';",
      '@import is not allowed: put the rules in this file',
    ],
    [
      'a typing error in a property',
      ':root { --color-acent: #174d80; }',
      'nothing reads --color-acent: look for a typing error',
    ],
  ])('stops %s', (_, css, problem) => {
    expect(check(css)).toContain(`theme.css:1: ${problem}`);
  });

  it('stops a property that nothing sets, and CSS that it cannot read', () => {
    expect(check('.badge { color: var(--color-gold); }')).toEqual([
      '--color-gold is read, but nothing sets it',
    ]);
    expect(check('.badge { color: red')).toEqual([expect.stringContaining('Unclosed block')]);
  });
});
