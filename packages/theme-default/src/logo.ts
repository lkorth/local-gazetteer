import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ThemeFile } from './index.js';
import type { Size } from './pictures.js';
import { pngSize, svgViewBox } from './pictures.js';

/** The logo of an instance, from `gazetteer.theme.ts`. */
export interface LogoConfig {
  /** An SVG or PNG file, for example `new URL('./theme/logo.svg', import.meta.url)`. */
  file: URL;
  /** Shown in dark mode instead of `file`. It needs the same proportions. */
  darkFile?: URL;
  /**
   * For a logo that has the name of the site in letters: the header shows the logo without the
   * name as text next to it.
   */
  replacesName?: boolean;
}

/** The largest logo file, in bytes. Every reader downloads it on the first visit. */
export const MAX_LOGO_BYTES = 100 * 1024;

/** The height in the `height` attribute. The stylesheet sets the height on the screen. */
const ATTRIBUTE_HEIGHT = 100;

export interface BuiltLogo {
  files: ThemeFile[];
  /** What the pages need, for `logo` in the asset manifest. */
  logo: { src: string; dark?: string; width: number; height: number; replacesName: boolean };
}

/** The files of a logo, with hashed names. Adds what is wrong with them to `problems`. */
export function buildLogo(
  hash: (content: string) => string,
  config: LogoConfig,
  problems: string[],
): BuiltLogo | undefined {
  const read = (url: URL, prefix: string): (Size & { file: ThemeFile }) | undefined => {
    const source = fileURLToPath(url.href);
    const problem = (text: string) => {
      problems.push(`logo: "${path.basename(source)}" ${text}`);
      return undefined;
    };
    const ext = path.extname(source);
    if (ext !== '.svg' && ext !== '.png') return problem('must be an .svg or .png file');
    let content: Buffer;
    try {
      content = readFileSync(source);
    } catch {
      return problem('does not exist');
    }
    if (content.length > MAX_LOGO_BYTES)
      return problem(
        `has ${Math.ceil(content.length / 1024)} KB, and a logo can have at most ${MAX_LOGO_BYTES / 1024} KB`,
      );
    const size = ext === '.svg' ? svgViewBox(content) : pngSize(content);
    if (typeof size === 'string') return problem(size);
    if (!size?.width || !size.height)
      return problem(
        ext === '.png'
          ? 'is not a PNG file'
          : 'needs a viewBox with a width and a height, such as "0 0 120 40"',
      );
    const file = `${prefix}-${hash(content.toString('latin1'))}${ext}`;
    return { ...size, file: { file, content } };
  };
  const light = read(config.file, 'logo');
  const dark = config.darkFile && read(config.darkFile, 'logo-dark');
  if (!light || (config.darkFile && !dark)) return undefined;
  const ratio = light.width / light.height;
  // A little room for a PNG, whose sizes are whole pixels.
  if (dark && Math.abs(dark.width / dark.height / ratio - 1) > 0.02) {
    problems.push('logo: the dark logo must have the same proportions as the light one');
    return undefined;
  }
  return {
    files: [light.file, ...(dark ? [dark.file] : [])],
    logo: {
      src: `/assets/${light.file.file}`,
      ...(dark ? { dark: `/assets/${dark.file.file}` } : {}),
      width: Math.max(1, Math.round(ATTRIBUTE_HEIGHT * ratio)),
      height: ATTRIBUTE_HEIGHT,
      replacesName: config.replacesName ?? false,
    },
  };
}
