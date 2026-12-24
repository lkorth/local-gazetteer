import { fileURLToPath } from 'node:url';

export * from './drafts.js';

/**
 * Absolute path of the editor script's entry point, for instance build scripts that bundle
 * and hash it. The script is a progressive enhancement: the editor works without it.
 */
export const editorScriptEntryPath = fileURLToPath(new URL('./main.ts', import.meta.url).href);
