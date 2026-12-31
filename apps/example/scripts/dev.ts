/**
 * `pnpm dev`: runs `wrangler dev` with scripts/dev-worker.ts, and brings changes to it that
 * wrangler doesn't see by itself:
 *
 * - The theme and the browser scripts: builds the assets again. Wrangler then reloads the Worker,
 *   which renders every page again.
 * - content/: saves each changed file as an edit of its page (dev-content.ts). Only Anytown has this.
 *
 * The arguments go to `wrangler dev`.
 */
import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync, watch } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { watchContent } from './dev-content.js';
import { settled } from './dev-watch.js';
import { appRoot } from './state.js';

const token = randomUUID();
const wranglerPackage = createRequire(import.meta.url).resolve('wrangler/package.json');
const wrangler = spawn(
  process.execPath,
  [
    path.join(path.dirname(wranglerPackage), 'bin', 'wrangler.js'),
    'dev',
    'scripts/dev-worker.ts',
    '--var',
    'LOCAL_DEV:true',
    '--var',
    `DEV_TOKEN:${token}`,
    ...process.argv.slice(2),
  ],
  // Over the IPC channel, wrangler says which address it listens on.
  { cwd: appRoot, stdio: ['inherit', 'inherit', 'inherit', 'ipc'] },
);

let assetBuild: ChildProcess | undefined;
const buildAssets = () =>
  new Promise<void>((resolve) => {
    assetBuild = spawn(process.execPath, ['--import', 'tsx', 'scripts/build-assets.ts'], {
      cwd: appRoot,
      stdio: 'inherit',
    });
    // A failed build has printed its error, and the next change tries again.
    assetBuild.on('close', () => resolve());
  });
const assetsChanged = settled(buildAssets);

/**
 * The sources of the assets: the theme of the instance, and the engine's packages, which only
 * change in a checkout of the engine.
 */
const packages = path.join(appRoot, 'node_modules', '@local-gazetteer');
const assetSources = [
  path.join(appRoot, 'theme'),
  ...['core', 'editor', 'map', 'offline', 'passkeys', 'reader', 'theme-default'].map((name) =>
    path.join(packages, name, 'src'),
  ),
].filter((dir) => existsSync(dir));
for (const dir of assetSources) watch(realpathSync(dir), { recursive: true }, assetsChanged);
// The folder and not the file, because many editors save by replacing the file.
watch(appRoot, (_event, file) => {
  if (file === 'gazetteer.theme.ts') assetsChanged();
});

let server: string | undefined;
// Only for Anytown, whose files stay the source of its pages. On a real site they don't.
watchContent(() => server, token);

wrangler.on('message', (message) => {
  const { event, ip, port } = JSON.parse(String(message)) as Record<string, string>;
  if (event !== 'DEV_SERVER_READY') return;
  server = `http://${ip === '0.0.0.0' || ip === '*' ? '127.0.0.1' : ip}:${port}`;
  // Renders the pages now, so that the first visit doesn't have to wait for it.
  fetch(`${server}/api/health`).catch(() => {});
});

// In a terminal, Ctrl+C reaches wrangler, which then exits. These are for `kill` and for a
// terminal that closes.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
  process.on(signal, () => wrangler.kill('SIGTERM'));
wrangler.on('exit', (code) => {
  assetBuild?.kill();
  // Ends the watchers too.
  process.exit(code ?? 1);
});
