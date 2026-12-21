import { fileURLToPath } from 'node:url';

/** Absolute path of the theme stylesheet, for instance build scripts that copy and hash it. */
export const themeStylesheetPath = fileURLToPath(new URL('./theme.css', import.meta.url));
