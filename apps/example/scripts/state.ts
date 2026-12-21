import path from 'node:path';

export const appRoot = path.join(import.meta.dirname, '..');

/**
 * Where local D1, R2 and cache data live. Same default as `wrangler dev`. Set PERSIST_DIR
 * to keep a second, separate copy, as the end-to-end tests do.
 */
export const stateDir = path.resolve(appRoot, process.env.PERSIST_DIR ?? '.wrangler/state');
