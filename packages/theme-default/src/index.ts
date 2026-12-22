import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Absolute path of the theme stylesheet. */
export const themeStylesheetPath = fileURLToPath(new URL('./theme.css', import.meta.url));

export interface ThemeFile {
  /** The name under /assets, with a hash of the content. */
  file: string;
  content: string | Buffer;
}

export interface BuiltTheme {
  stylesheet: ThemeFile;
  fonts: ThemeFile[];
}

/**
 * The files of the theme, for the asset build of an instance. Each font gets a hashed name,
 * and the stylesheet points at that name, so its own hash changes when a font changes.
 */
export function buildTheme(hash: (content: string) => string): BuiltTheme {
  const fonts = new Map<string, ThemeFile>();
  const css = readFileSync(themeStylesheetPath, 'utf8').replace(
    /url\('(\.\/fonts\/([a-z0-9-]+)\.woff2)'\)/g,
    (_, relative: string, name: string) => {
      const content = readFileSync(path.join(path.dirname(themeStylesheetPath), relative));
      const file = `font-${name}-${hash(content.toString('latin1'))}.woff2`;
      fonts.set(name, { file, content });
      return `url('/assets/${file}')`;
    },
  );
  return {
    stylesheet: { file: `theme-${hash(css)}.css`, content: css },
    fonts: [...fonts.values()],
  };
}
