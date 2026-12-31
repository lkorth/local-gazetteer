import type { AtRule, Declaration, Root, Rule } from 'postcss';
import postcss from 'postcss';

/**
 * The check of a theme: what every theme must keep, so that a site stays easy to read and a
 * reader who knows one site can use the next (decision 0011). The asset build stops on a
 * problem, so a theme that breaks a rule never reaches readers.
 */

/** One stylesheet. Later ones win over earlier ones, and the first is the engine's own. */
export interface ThemeLayer {
  /** How a problem names it, for example `theme.css`. */
  name: string;
  css: string;
}

/** Colors that mean something. They are the same on every site. */
export const FIXED_COLORS = [
  'missing',
  'missing-tint',
  'change',
  'change-tint',
  'caution',
  'warning',
  'focus',
  'added',
  'removed',
].map((name) => `--color-${name}`);

const pairs = (texts: string[], backgrounds: string[], minimum: number) =>
  texts.flatMap((text) => backgrounds.map((bg) => [text, bg, minimum] as const));

/** The contrast that each pair of colors needs, in light and in dark. */
export const CONTRAST_PAIRS: readonly (readonly [front: string, back: string, minimum: number])[] =
  [
    ...pairs(
      ['text'],
      ['bg', 'surface', 'sunk', 'added', 'removed', 'warning', 'accent-tint', 'change-tint'],
      7,
    ),
    ...pairs(['muted', 'accent', 'accent-strong', 'missing'], ['bg', 'surface'], 7),
    ...pairs(['on-accent'], ['accent', 'accent-strong'], 7),
    ...pairs(['header-text', 'header-link'], ['header'], 7),
    // Colored text on its own tint.
    ['accent', 'accent-tint', 5.9],
    // Notes in the search suggestion that is selected.
    ['muted', 'accent-tint', 4.5],
    ['change', 'change-tint', 5.9],
    ['missing', 'missing-tint', 5.9],
    ['caution', 'warning', 5.9],
    // The names on the map, on water and on green land.
    ...pairs(['text'], ['map-water', 'map-green'], 7),
    ...pairs(['muted'], ['map-water', 'map-green'], 4.5),
    // Edges of controls, and the focus ring.
    ...pairs(['control', 'focus'], ['bg', 'surface'], 3),
    ['header-focus', 'header', 3],
  ];

/** Properties that no stylesheet reads, because the map script does (decision 0013). */
const READ_BY_THE_MAP = ['--color-map-water', '--color-map-green'];

const MIN_TEXT_PX = 16;

/**
 * The credit of the map is the only text that can be smaller. The site has to show it, and hardly
 * anyone reads it (decision 0011).
 */
const MIN_CREDIT_PX = 12;

const COLOR_PROPERTY =
  /^(?:color|background(?:-color|-image)?|border(?:-[a-z-]+)?|outline(?:-color)?|fill|stroke|(?:box|text)-shadow|text-decoration(?:-color)?|accent-color|caret-color|column-rule(?:-color)?)$/;
/**
 * A `url()` in a stylesheet. The first two groups hold a quoted address. The third holds one
 * without quotes, and then the match ends in `(` if the address has a bracket, which CSS does
 * not allow there. No part can match the same text as the one before it, and an address stops
 * at the next bracket or quote, so the time grows only with the length of the stylesheet.
 */
export const CSS_URL =
  /url\(\s*(?:(?:"((?:[^"\\\n\r\u2028\u2029]|\\.)*)"|'((?:[^'\\\n\r\u2028\u2029]|\\.)*)')\s*\)|((?:[^\s()][^()]*)?)[()])/g;

/** The address in a match of `CSS_URL`. */
export function cssAddress([, double, single, bare = '']: readonly (string | undefined)[]): string {
  return double ?? single ?? bare.trimEnd();
}

const COLOR_VALUE =
  /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(|(?<![\w-])(?:black|white|gr[ae]y|silver|red|maroon|crimson|orange|gold|yellow|olive|lime|green|teal|aqua|cyan|blue|navy|purple|violet|indigo|fuchsia|magenta|pink|brown|tan|beige|ivory)(?![\w-])/i;

type Mode = 'light' | 'dark';

/** The custom properties at the root, as the browser sees them in each mode. */
function rootProperties(roots: readonly Root[]): Record<Mode, Map<string, string>> {
  const light = new Map<string, string>();
  const dark = new Map<string, string>();
  for (const root of roots)
    root.walkDecls(/^--/, (decl) => {
      const scope = scopeOf(decl);
      if (scope === 'light') light.set(decl.prop, decl.value);
      // A later rule for every mode also wins over an earlier rule for dark.
      if (scope) dark.set(decl.prop, decl.value);
    });
  return { light, dark };
}

/** Where a declaration applies to the whole page: always, only in dark mode, or null. */
function scopeOf(decl: Declaration): Mode | null {
  const rule = decl.parent;
  if (!rule || !isRule(rule) || rule.selector !== ':root') return null;
  const outer = rule.parent;
  if (!outer || outer.type === 'root') return 'light';
  const media = outer as AtRule;
  const isDark = media.name === 'media' && /^\(prefers-color-scheme:\s*dark\)$/.test(media.params);
  return isDark && media.parent?.type === 'root' ? 'dark' : null;
}

function isRule(node: { type: string }): node is Rule {
  return node.type === 'rule';
}

/** The value of a property, with each `var()` that is a whole value followed to its end. */
function resolve(properties: ReadonlyMap<string, string>, name: string): string | undefined {
  let value = properties.get(name);
  for (let steps = 0; steps < 10; steps++) {
    const next = /^var\((--[\w-]+)\)$/.exec(value ?? '')?.[1];
    if (!next) return value;
    value = properties.get(next);
  }
  return undefined;
}

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG contrast of two colors, each as `#rrggbb`. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const isHex = (value: string | undefined): value is string => /^#[0-9a-f]{6}$/i.test(value ?? '');

/** The lengths in a value, in pixels. A length that depends on something else is left out. */
function pixels(value: string): number[] {
  return [...value.matchAll(/(?<![\w.-])(\d+(?:\.\d+)?|\.\d+)(px|rem|pt)\b/g)].map(
    ([, n, unit]) => Number(n) * (unit === 'rem' ? 16 : unit === 'pt' ? 4 / 3 : 1),
  );
}

/** The color behind the header in each mode, for a theme that passed `checkTheme`. */
export function headerColors(layers: readonly ThemeLayer[]): Record<Mode, string> {
  const properties = rootProperties(layers.map(({ css }) => postcss.parse(css)));
  return {
    light: resolve(properties.light, '--color-header') ?? '',
    dark: resolve(properties.dark, '--color-header') ?? '',
  };
}

/** Every problem of a theme, as sentences. Empty if the theme keeps the rules. */
export function checkTheme(layers: readonly ThemeLayer[]): string[] {
  const problems: string[] = [];
  const roots: Root[] = [];
  for (const { name, css } of layers) {
    try {
      roots.push(postcss.parse(css, { from: name }));
    } catch (error) {
      return [error instanceof Error ? error.message : String(error)];
    }
  }
  const [base, ...changes] = roots;
  if (!base) return [];
  const before = rootProperties([base]);
  const after = rootProperties(roots);

  const read = new Set<string>(READ_BY_THE_MAP);
  for (const root of roots)
    root.walkDecls((decl) => {
      for (const [, name = ''] of decl.value.matchAll(/var\(\s*(--[\w-]+)/g)) read.add(name);
    });
  changes.forEach((root, i) => {
    const file = layers[i + 1]?.name ?? '';
    problems.push(...layerProblems(root, before.light, read).map((p) => `${file}${p}`));
  });
  for (const name of read)
    if (!isDefined(roots, name)) problems.push(`${name} is read, but nothing sets it`);

  for (const mode of ['light', 'dark'] as const) {
    // Every mode has the names of dark mode, because each rule for light applies to dark too.
    for (const name of after.dark.keys())
      if (name.startsWith('--color-') && resolve(after[mode], name) === undefined)
        problems.push(
          `in ${mode} mode, ${name} has no color: its var() goes in a circle, or leads to a property with no value`,
        );
    for (const [front, back, minimum] of CONTRAST_PAIRS) {
      const [a, b] = [front, back].map((name) => resolve(after[mode], `--color-${name}`));
      // A value of another form, or none, has a problem of its own.
      if (!isHex(a) || !isHex(b)) continue;
      const ratio = contrast(a, b);
      if (ratio < minimum)
        problems.push(
          `in ${mode} mode, --color-${front} on --color-${back} has a contrast of ${(Math.floor(ratio * 10) / 10).toFixed(1)} to 1, and it needs ${minimum} to 1`,
        );
    }
  }
  return [...new Set(problems)];
}

function isDefined(roots: readonly Root[], name: string): boolean {
  return roots.some((root) => {
    let found = false;
    root.walkDecls(name, () => {
      found = true;
    });
    return found;
  });
}

/** The problems of one stylesheet that changes the engine's own. Each starts with its line. */
function layerProblems(
  root: Root,
  base: ReadonlyMap<string, string>,
  read: ReadonlySet<string>,
): string[] {
  const problems: string[] = [];
  const at = (node: Declaration | AtRule, text: string) =>
    problems.push(`:${node.source?.start?.line ?? 0}: ${text}`);

  root.walkAtRules('import', (rule) => {
    at(rule, '@import is not allowed: put the rules in this file');
  });

  const darkColors = new Set<string>();
  root.walkDecls(/^--color-/, (decl) => {
    if (scopeOf(decl) === 'dark') darkColors.add(decl.prop);
  });

  root.walkDecls((decl) => {
    const { prop, value } = decl;
    for (const match of value.matchAll(CSS_URL)) {
      const url = cssAddress(match);
      if (!/^\.{1,2}\//.test(url))
        at(decl, `"${url}" is not a file of the theme: use a path that starts with ./`);
      else if (match[0].endsWith('('))
        at(decl, `the address that starts with "${url}" has a bracket, so put quotes around it`);
    }

    if (prop.startsWith('--')) customProperty(decl);
    else {
      // The `?` keeps the search from starting again at each `url(` that is not closed.
      const colors = value.replace(/url\([^)]*\)?/g, (url) => (url.endsWith(')') ? '' : url));
      if (COLOR_PROPERTY.test(prop) && COLOR_VALUE.test(colors))
        at(decl, `${prop} has a color of its own: set a --color property, and read it with var()`);
      const minimum = isMapCredit(decl) ? MIN_CREDIT_PX : MIN_TEXT_PX;
      if ((prop === 'font-size' || prop === 'font') && isSmall(value, minimum))
        at(decl, `text must be at least ${minimum}px`);
      if (
        /^outline(?:-style|-width|-color)?$/.test(prop) &&
        value
          .split(/\s+/)
          .some((part) => /^(?:none|hidden|transparent|0(?:px|rem|em)?)$/.test(part))
      )
        at(decl, 'the focus ring must stay: people who use a keyboard need to see where they are');
    }
  });
  return problems;

  function customProperty(decl: Declaration) {
    const { prop, value } = decl;
    if (!read.has(prop)) {
      at(decl, `nothing reads ${prop}: look for a typing error`);
      return;
    }
    if (prop.startsWith('--color-')) {
      const scope = scopeOf(decl);
      if (FIXED_COLORS.includes(prop))
        at(decl, `${prop} has the same meaning on every site, so a theme cannot change it`);
      else if (!scope)
        at(decl, `set ${prop} on :root, or on :root in @media (prefers-color-scheme: dark)`);
      else if (!isHex(value) && !/^var\(--color-[\w-]+\)$/.test(value))
        at(decl, `${prop} must be a color such as #185a4a, or var() with another --color property`);
      else if (scope === 'light' && isHex(value) && !darkColors.has(prop))
        at(decl, `${prop} has no value for dark mode`);
    }
    const engineValue = base.get(prop);
    if (engineValue === undefined) return;
    const smallest = Math.min(...pixels(value));
    if (prop.startsWith('--text-')) {
      if (isSmall(value, MIN_TEXT_PX)) at(decl, `${prop} must be at least ${MIN_TEXT_PX}px`);
      else if (scopeOf(decl) && smallest < Math.min(...pixels(engineValue)))
        at(decl, `${prop} can be larger than ${engineValue}, but not smaller`);
    }
    if (prop === '--target' && smallest < Math.min(...pixels(engineValue)))
      at(decl, `${prop} can be larger than ${engineValue}, but not smaller`);
  }
}

/** True if a rule is for the credit of the map and for nothing else. */
function isMapCredit({ parent }: Declaration): boolean {
  return (
    parent !== undefined &&
    isRule(parent) &&
    parent.selectors.every((selector) => /(?:^|[\s>])\.map-credit$/.test(selector))
  );
}

/** True if a font size can be below the smallest one. A size relative to the parent can be. */
function isSmall(value: string, minimum: number): boolean {
  // In the short form, the line height comes after a slash.
  const size = value.replace(/\/\s*\S+/, '');
  if (pixels(size).some((px) => px < minimum)) return true;
  return [...size.matchAll(/(?<![\w.-])(\d+(?:\.\d+)?|\.\d+)(em|%)/g)].some(
    ([, n, unit]) => Number(n) < (unit === 'em' ? 1 : 100),
  );
}
