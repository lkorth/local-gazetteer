import { fileURLToPath } from 'node:url';

export * from './maps-link.js';
export * from './relative.js';
export * from './suggest.js';

/**
 * Absolute path of the reader script's entry point, for build scripts that bundle and hash
 * it. Every page loads the script, and every page works without it (decision 0009).
 */
export const readerScriptEntryPath = fileURLToPath(new URL('./main.ts', import.meta.url).href);
