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
  D1AddedAccounts,
  D1HiddenVersions,
  D1PageProtection,
  D1PageRepository,
  D1Reports,
  D1UserRepository,
  answerQuestion,
  askQuestion,
  bootstrapInstance,
  changeAnswer,
  changePhoto,
  changeQuestion,
  checkExternalLinks,
  createPublishDeps,
  rebuildAll,
  storePhoto,
  submitRevision,
} from '@local-gazetteer/server';
import type { AuthorStanding } from '@local-gazetteer/core';
import {
  BASEMAP_PREFIX,
  changesToKeep,
  checkPhotoCorrection,
  cleanPhoto,
  versionsWithText,
  vocabularyFromSeed,
} from '@local-gazetteer/core';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { getPlatformProxy } from 'wrangler';
import config from '../gazetteer.config.js';
import seed from '../gazetteer.seed.js';
import { buildArchive } from './basemap/archive.js';
import { DRAWING } from './basemap/drawing.js';
import { loadContentDir } from './content/load.js';
import { LINK_CHECKS, LINK_NETWORK } from './content/links.js';
import { SEED_PHOTOS } from './content/photos.js';
import { SEED_QUESTIONS } from './content/questions.js';
import { SEED_REPORTS } from './content/reports.js';
import type { SeedRevision } from './content/plan.js';
import { buildSeedPlan } from './content/plan.js';
import { ADDED_PERSON, ADMIN, MODERATOR } from './content/users.js';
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
    const standingOf = (id: string): { id: string } & AuthorStanding => {
      const user = plan.users.find((u) => u.id === id);
      if (!user) throw new Error(`unknown author ${id}`);
      const publishedEditCount = editCounts.get(id) ?? 0;
      return { id, trustLevel: user.trustLevel, publishedEditCount, status: 'active' };
    };
    /** The ids of the questions by their text. */
    const questionIds = new Map<string, string>();
    const submit = async ({ answers, ...revision }: SeedRevision) => {
      const author = standingOf(revision.authorId);
      const answered = answers === undefined ? undefined : questionIds.get(answers);
      if (answers !== undefined && !answered) throw new Error(`nobody asked: ${answers}`);
      // Store every revision first, then render each page once with rebuildAll below.
      // Rendering after every historical edit would render each page about 17 times.
      const result = await submitRevision(
        deps,
        { ...revision, author, ...(answered && { questionIds: [answered] }) },
        { render: false },
      );
      if (!result.ok) throw new Error(`${revision.slug}: ${result.errors.join('; ')}`);
      if (result.status === 'published') {
        published++;
        editCounts.set(author.id, author.publishedEditCount + 1);
      } else pending++;
    };
    // Before the pages, which name them.
    const { IMAGES: images } = env;
    if (!images) throw new Error('wrangler.jsonc has no Images binding');
    for (const seeded of SEED_PHOTOS) {
      const { id, uploaderId, details, daysAgo, hiddenFor, correction, drawing } = seeded;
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
      if (correction) {
        const by = { actorId: MODERATOR.id, reason: '', region: null };
        const { status } = await changePhoto(at(daysAgo - 1), photo, 'approve', by);
        const approved = await deps.photos.find(id);
        if (status !== 'changed' || !approved)
          throw new Error(`a photo is not approved: ${status}`);
        const checked = checkPhotoCorrection(approved, correction.changes);
        if (!checked.ok) throw new Error(checked.errors.join('; '));
        const outcome = await deps.photos.propose(
          approved,
          {
            id: randomBytes(16).toString('hex'),
            changes: changesToKeep(approved, checked),
            fields: checked.changed,
          },
          {
            actorId: uploaderId,
            region: null,
            now: at(correction.daysAgo).now(),
            newId: () => crypto.randomUUID(),
          },
        );
        if (outcome.status !== 'stored') throw new Error(`no correction waits: ${outcome.status}`);
      }
      if (hiddenFor === undefined) continue;
      const by = { actorId: MODERATOR.id, reason: hiddenFor, region: null };
      const { status } = await changePhoto(at(4), photo, 'hide', by);
      if (status !== 'changed') throw new Error(`a photo is not hidden: ${status}`);
    }
    for (const revision of plan.revisions) if (!revision.answers) await submit(revision);

    // The pages are there now, and the edits that answer a question come after it.
    for (const seeded of SEED_QUESTIONS) {
      const { pageSlug, authorId, daysAgo, then, isWithdrawn, answers = [], ...details } = seeded;
      const daysBefore = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      const asked = await askQuestion(deps, pageSlug, details, standingOf(authorId), {
        render: false,
        createdAt: daysBefore(daysAgo),
      });
      if (asked.status !== 'stored') throw new Error(`"${details.text}": ${asked.status}`);
      questionIds.set(details.text, asked.id);
      for (const answer of answers) {
        const createdAt = daysBefore(answer.daysAgo);
        const about = { id: asked.id, pageSlug };
        const author = standingOf(answer.authorId);
        const result = await answerQuestion(deps, about, answer.text, author, {
          render: false,
          createdAt,
        });
        const stored = result.status === 'stored' ? await deps.answers.find(result.id) : null;
        if (!stored) throw new Error(`"${answer.text}": ${result.status}`);
        const step = answer.isWithdrawn ? 'withdraw' : answer.then?.action;
        if (!step) continue;
        const by = {
          actorId: answer.isWithdrawn ? answer.authorId : MODERATOR.id,
          reason: answer.then?.reason ?? '',
          region: null,
        };
        const { status } = await changeAnswer(deps, stored, step, by, {
          render: false,
          at: createdAt,
        });
        if (status !== 'changed') throw new Error(`"${answer.text}" did not change: ${status}`);
      }
      const step = isWithdrawn ? 'withdraw' : then?.action;
      const question = await deps.questions.find(asked.id);
      if (!step || !question) continue;
      const by = {
        actorId: isWithdrawn ? authorId : MODERATOR.id,
        reason: then?.reason ?? '',
        region: null,
      };
      const at = daysBefore(daysAgo - 1);
      const { status } = await changeQuestion(deps, question, step, by, { render: false, at });
      if (status !== 'changed') throw new Error(`"${details.text}" did not change: ${status}`);
    }
    for (const revision of plan.revisions) if (revision.answers) await submit(revision);

    const hiding = new D1HiddenVersions(env.DB);
    for (const { slug, from, moderatorId, reason, at } of plan.hiddenVersions) {
      const page = await hiding.versionsOf(slug);
      const first = page.versions.find((version) => version.createdAt === from);
      const ids = versionsWithText(page.versions, first?.id ?? '').map((version) => version.id);
      const by = { actorId: moderatorId, reason, region: null, now: new Date(at) };
      // The rebuild below renders the pages with the summaries.
      const outcome = await hiding.hide(page, ids, by, { targets: [], heldUntil: 0 });
      if (!ids.length || outcome.status !== 'changed')
        throw new Error(`the versions of ${slug} are not hidden: ${outcome.status}`);
    }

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
      if (suggestion) await submit(suggestion);
    }
    const reports = new D1Reports(env.DB);
    for (const { kind, about, daysAgo, closedAs, ...report } of SEED_REPORTS) {
      const target = kind === 'question' ? questionIds.get(about) : about;
      if (target === undefined || !(await reports.subjectFor({ kind, target }, null)))
        throw new Error(`a report is about nothing that readers see: ${about}`);
      const id = crypto.randomUUID();
      const now = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
      await reports.add({ kind, target, ...report }, { id, now });
      if (!closedAs) continue;
      const outcome = await reports.decide(id, closedAs, {
        actorId: MODERATOR.id,
        region: null,
        now,
      });
      if (outcome !== 'done') throw new Error(`a report is not closed: ${outcome}`);
    }
    const added = new D1AddedAccounts(env.DB);
    const entryId = randomBytes(16).toString('hex');
    const addedNow = await added.add(
      { id: entryId, ...ADDED_PERSON },
      { actorId: ADMIN.id, region: null, now: new Date(), newId: () => crypto.randomUUID() },
    );
    if (addedNow !== 'done') throw new Error(`${ADDED_PERSON.email} is not added: ${addedNow}`);
    await added.finishEmail(entryId, 1, 'sent');
    for (const daysAgo of LINK_CHECKS)
      await checkExternalLinks(
        env.DB,
        config,
        LINK_NETWORK,
        () => new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000),
      );
    const { basemap, bounds } = config.map;
    if (basemap)
      await env.CONTENT.put(`${BASEMAP_PREFIX}${basemap.file}`, buildArchive(DRAWING, bounds));
    const keys = await rebuildAll(deps);
    console.log(
      `seed: ${plan.pageCount} pages, ${published} published revisions, ${pending} pending review, ${keys.length} static files, ${SEED_PHOTOS.length} photos, ${SEED_QUESTIONS.length} questions, ${SEED_REPORTS.length} reports`,
    );
  }
} finally {
  await dispose();
}

// The local edge cache may hold pages from before the seed.
rmSync(path.join(stateDir, 'v3', 'cache'), { recursive: true, force: true });
