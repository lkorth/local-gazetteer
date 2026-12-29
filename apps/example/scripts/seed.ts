/**
 * Loads the demo content into the LOCAL stack: the same D1 database and R2 bucket that
 * `wrangler dev` uses, under .wrangler/state. Runs entirely on this machine. It never
 * contacts Cloudflare.
 *
 * Every revision goes through the real write path (`submitRevision`), so seeding also
 * exercises validation, moderation and link tracking. Rendering happens once at the end.
 */
import type { Env } from '@local-gazetteer/server';
import {
  D1PageProtection,
  D1PageRepository,
  D1UserRepository,
  bootstrapInstance,
  changePhoto,
  createPublishDeps,
  rebuildAll,
  storePhoto,
  submitRevision,
} from '@local-gazetteer/server';
import type { AuthorStanding } from '@local-gazetteer/core';
import { BASEMAP_PREFIX, cleanPhoto, vocabularyFromSeed } from '@local-gazetteer/core';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { getPlatformProxy } from 'wrangler';
import config from '../gazetteer.config.js';
import seed from '../gazetteer.seed.js';
import { buildArchive } from './basemap/archive.js';
import { DRAWING } from './basemap/drawing.js';
import { loadContentDir } from './content/load.js';
import { SEED_PHOTOS } from './content/photos.js';
import type { SeedRevision } from './content/plan.js';
import { buildSeedPlan } from './content/plan.js';
import { MODERATOR } from './content/users.js';
import { appRoot as root, stateDir } from './state.js';

// Local migrations only. --local never contacts Cloudflare.
execFileSync('wrangler', ['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', stateDir], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: 'true' },
});
const handWritten = loadContentDir(path.join(root, 'content'));
const plan = buildSeedPlan(config, vocabularyFromSeed(seed), handWritten, {
  seed: 1871,
  now: new Date(),
  generatedCount: 80,
  days: 400,
});
const assets = JSON.parse(
  readFileSync(path.join(root, 'public', 'assets', 'manifest.json'), 'utf8'),
);

const { env, dispose } = await getPlatformProxy<Env>({
  configPath: path.join(root, 'wrangler.jsonc'),
  persist: { path: path.join(stateDir, 'v3') },
  remoteBindings: false,
});
try {
  const repo = new D1PageRepository(env.DB);
  if ((await repo.listPages()).length > 0) {
    console.error('seed: the local database already has pages. Run `pnpm reset` to start over.');
    process.exitCode = 1;
  } else {
    const users = new D1UserRepository(env.DB);
    for (const user of plan.users)
      await users.upsert({ ...user, createdAt: '2025-01-01T00:00:00.000Z' });
    // The same bootstrap a new instance runs: the vocabulary from the seed, and a first admin.
    // The admin is the seed's admin editor, which is an admin already, so the bootstrap
    // keeps the account and returns a sign-in link for it.
    const bootstrap = await bootstrapInstance(env.DB, config, {
      seed,
      admin: { email: 'extension@anytown.example', displayName: 'County Extension Office' },
      linkOrigin: 'http://localhost:8787',
      now: new Date(),
      newId: () => crypto.randomUUID(),
    });
    console.log(`seed: ${bootstrap.entries} vocabulary entries`);
    console.log(`seed: the admin's sign-in link, for 15 minutes: ${bootstrap.signInLink ?? ''}`);

    const deps = await createPublishDeps(env, config, {
      origin: config.site.origin,
      cache: null,
      assets,
    });
    const editCounts = new Map<string, number>();
    let published = 0;
    let pending = 0;
    const submit = async (revision: SeedRevision) => {
      const user = plan.users.find((u) => u.id === revision.authorId);
      if (!user) throw new Error(`unknown author ${revision.authorId}`);
      const author: { id: string } & AuthorStanding = {
        id: user.id,
        trustLevel: user.trustLevel,
        publishedEditCount: editCounts.get(user.id) ?? 0,
        status: 'active',
      };
      // Store every revision first, then render each page once with rebuildAll below.
      // Rendering after every historical edit would render each page about 17 times.
      const result = await submitRevision(deps, { ...revision, author }, { render: false });
      if (!result.ok) throw new Error(`${revision.slug}: ${result.errors.join('; ')}`);
      if (result.status === 'published') {
        published++;
        editCounts.set(user.id, (editCounts.get(user.id) ?? 0) + 1);
      } else pending++;
    };
    // Before the pages, which name them.
    const { IMAGES: images } = env;
    if (!images) throw new Error('wrangler.jsonc has no Images binding');
    for (const { id, uploaderId, details, daysAgo, hiddenFor, drawing } of SEED_PHOTOS) {
      const user = plan.users.find((u) => u.id === uploaderId);
      if (!user) throw new Error(`unknown uploader ${uploaderId}`);
      const png = await images.input(new Blob([drawing]).stream()).output({ format: 'image/png' });
      const file = cleanPhoto(new Uint8Array(await png.response().arrayBuffer()));
      if (!file.ok) throw new Error(`a drawing became no photo: ${file.problem}`);
      const { contentLicense } = config.site;
      const own = {
        license: contentLicense?.name ?? null,
        licenseUrl: contentLicense?.url ?? null,
      };
      const at = (days: number) => ({
        ...deps,
        now: () => new Date(Date.now() - days * 24 * 60 * 60 * 1000),
      });
      const { license } = details;
      const stored = await storePhoto(
        at(daysAgo),
        images,
        file.photo,
        { ...details, ...(license === undefined ? own : { license, licenseUrl: null }) },
        {
          id: user.id,
          trustLevel: user.trustLevel,
          publishedEditCount: 0,
          status: 'active',
        },
        id,
      );
      const photo = stored.ok ? await deps.photos.find(stored.id) : null;
      if (!photo) throw new Error(`${uploaderId} could not upload a photo`);
      if (hiddenFor === undefined) continue;
      const by = { actorId: MODERATOR.id, reason: hiddenFor, region: null };
      const { status } = await changePhoto(at(4), photo, 'hide', by);
      if (status !== 'changed') throw new Error(`a photo is not hidden: ${status}`);
    }
    for (const revision of plan.revisions) await submit(revision);

    const protection = new D1PageProtection(env.DB);
    for (const { slug, moderatorId, reason, at, suggestion } of plan.protectedPages) {
      const outcome = await protection.change({ slug, version: '' }, true, {
        actorId: moderatorId,
        reason,
        region: null,
        now: new Date(at),
        newId: () => crypto.randomUUID(),
      });
      if (outcome !== 'changed') throw new Error(`${slug} is not protected: ${outcome}`);
      await submit(suggestion);
    }
    const { basemap, bounds } = config.map;
    if (basemap)
      await env.CONTENT.put(`${BASEMAP_PREFIX}${basemap.file}`, buildArchive(DRAWING, bounds));
    const keys = await rebuildAll(deps);
    console.log(
      `seed: ${plan.pageCount} pages, ${published} published revisions, ${pending} pending review, ${keys.length} static files, ${SEED_PHOTOS.length} photos`,
    );
  }
} finally {
  await dispose();
}

// The local edge cache may hold pages from before the seed.
rmSync(path.join(stateDir, 'v3', 'cache'), { recursive: true, force: true });
