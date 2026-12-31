import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ThemeLayer } from './check.js';
import { CSS_URL, checkTheme, cssAddress, headerColors } from './check.js';
import type { BuiltLogo, LogoConfig } from './logo.js';
import { buildLogo } from './logo.js';

export type { ThemeLayer } from './check.js';
export { checkTheme } from './check.js';
export type { BuiltIcons } from './icons.js';
export { ICON_FILES, MAX_ICON_BYTES, buildIcons } from './icons.js';
export type { BuiltLogo, LogoConfig } from './logo.js';
export { MAX_LOGO_BYTES } from './logo.js';

/** The built-in themes. Survey is the stylesheet that the others change. */
export const THEMES = ['survey', 'timetable', 'trailhead', 'broadside'] as const;

export type ThemeName = (typeof THEMES)[number];

/** The theme of an instance, from `gazetteer.theme.ts`. */
export interface ThemeConfig {
  /** The built-in theme to use, or to start from. */
  base: ThemeName;
  /**
   * A stylesheet of the instance, on top of the built-in theme, for example
   * `new URL('./theme/theme.css', import.meta.url)`. docs/themes.md explains how to write one.
   */
  stylesheet?: URL;
  /** A logo in the header. docs/themes.md explains the options. */
  logo?: LogoConfig;
}

/** Identity function that gives a theme file its type. */
export function defineTheme(theme: ThemeConfig): ThemeConfig {
  return theme;
}

/** The largest font file, in bytes. Every reader downloads it on the first visit. */
export const MAX_FONT_BYTES = 40 * 1024;

export interface ThemeFile {
  /** The name under /assets, with a hash of the content. */
  file: string;
  content: string | Buffer;
}

export interface BuiltTheme {
  stylesheet: ThemeFile;
  /** The fonts and pictures that the stylesheet uses, and the logo. */
  files: ThemeFile[];
  /** The color of the header, which browsers can take for their own bars. */
  themeColor: { light: string; dark: string };
  /** The logo, if the theme has one, for the asset manifest. */
  logo?: BuiltLogo['logo'];
}

/** Absolute path of the engine's own stylesheet, which every theme starts from. */
export const themeStylesheetPath = fileURLToPath(new URL('./theme.css', import.meta.url).href);

const FILE_TYPES = ['.woff2', '.svg', '.png', '.webp', '.jpg', '.avif'];

/** The stylesheets of a theme, in order. A later one wins. */
export function themeStylesheets({ base, stylesheet }: ThemeConfig): string[] {
  if (!THEMES.includes(base))
    throw new Error(`There is no theme "${base}". The themes are ${THEMES.join(', ')}.`);
  return [
    themeStylesheetPath,
    ...(base === 'survey'
      ? []
      : [fileURLToPath(new URL(`./themes/${base}.css`, import.meta.url).href)]),
    ...(stylesheet ? [fileURLToPath(stylesheet.href)] : []),
  ];
}

/**
 * The files of a theme, for the asset build of an instance: one stylesheet, the fonts and
 * pictures it names, and the logo. Each file gets a hashed name, and the stylesheet points at
 * that name, so its own hash changes when a font changes. Throws if the theme breaks a rule of
 * `checkTheme`, or the logo is not usable, with every problem in the message.
 */
export function buildTheme(
  hash: (content: string) => string,
  theme: ThemeConfig = { base: 'survey' },
): BuiltTheme {
  const paths = themeStylesheets(theme);
  const layers: ThemeLayer[] = paths.map((file) => ({
    name: path.basename(file),
    css: readFileSync(file, 'utf8'),
  }));
  const problems = checkTheme(layers);
  const files = new Map<string, ThemeFile>();
  const css = layers.map((layer, i) =>
    layer.css.replace(CSS_URL, (match, ...groups: (string | undefined)[]) => {
      const relative = cssAddress([match, ...groups]);
      // `checkTheme` reports the others: an address that is not a file of the theme, and one with
      // a bracket and no quotes, where the match ends in `(`.
      if (!/^\.{1,2}\//.test(relative) || !match.endsWith(')')) return match;
      const source = path.join(path.dirname(paths[i] ?? ''), relative);
      const { name, ext } = path.parse(source);
      const problem = (text: string) => {
        problems.push(`${layer.name}: "${relative}" ${text}`);
        return match;
      };
      if (!FILE_TYPES.includes(ext)) return problem(`must be one of ${FILE_TYPES.join(', ')}`);
      let content: Buffer;
      try {
        content = readFileSync(source);
      } catch {
        return problem('does not exist');
      }
      if (ext === '.woff2' && content.length > MAX_FONT_BYTES)
        return problem(
          `has ${Math.ceil(content.length / 1024)} KB, and a font can have at most ${MAX_FONT_BYTES / 1024} KB`,
        );
      const kind = ext === '.woff2' ? 'font' : 'theme';
      const safeName = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const file = `${kind}-${safeName}-${hash(content.toString('latin1'))}${ext}`;
      files.set(source, { file, content });
      return `url('/assets/${file}')`;
    }),
  );
  const logo = theme.logo && buildLogo(hash, theme.logo, problems);
  if (problems.length) throw new Error(`The theme is not valid:\n- ${problems.join('\n- ')}`);
  const content = css.join('\n');
  return {
    stylesheet: { file: `theme-${hash(content)}.css`, content },
    files: [...files.values(), ...(logo?.files ?? [])],
    themeColor: headerColors(layers),
    ...(logo ? { logo: logo.logo } : {}),
  };
}
