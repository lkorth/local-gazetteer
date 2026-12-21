/** Deletes all local state (D1, R2, cache) so the next seed starts from nothing. */
import { rmSync } from 'node:fs';
import path from 'node:path';
import { stateDir } from './state.js';

rmSync(stateDir, { recursive: true, force: true });
console.log(`reset: removed ${path.relative(process.cwd(), stateDir) || stateDir}`);
