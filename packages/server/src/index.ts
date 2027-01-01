import type { GazetteerConfig } from '@local-gazetteer/core';
import { validateConfig } from '@local-gazetteer/core';
import { createApp } from './app.js';
import { createPublishDeps, readAssets } from './deps.js';
import { edgeCache } from './edit-routes.js';
import type { Env } from './env.js';
import { checkExternalLinks } from './link-checks.js';
import { internet } from './link-fetcher.js';
import { RENDERS_PER_REQUEST, RENDERS_PER_SCHEDULED_RUN, renderQueued } from './publish.js';
import { cleanUpPhotos } from './photo-store.js';
import { warnAboutMissingPrivacyPage } from './privacy-page.js';
import { refreshSearchEngines } from './search-engines.js';
import {
  D1SiteRebuild,
  REBUILD_CRON,
  REBUILD_TIME_IN_JOB,
  continueRebuild,
} from './site-rebuild.js';
import type { WorkerOptions } from './session.js';

export type { Env } from './env.js';
export { createApp } from './app.js';
export { D1PageRepository, D1UserRepository } from './d1-repository.js';
export { R2HtmlStore } from './r2-html-store.js';
export { CloudflareApiPurger, CompositePurger, LocalCachePurger } from './purge.js';
export { createPublishDeps, createPurger, loadAssets } from './deps.js';
export {
  approveCombinedEdit,
  approveRevision,
  rebuildAll,
  renderQueued,
  renderTarget,
  submitRevision,
  syncDescriptionTitles,
} from './publish.js';
export { D1AccountRepository } from './accounts.js';
export { D1AccountAdmin } from './account-admin.js';
export type { ChangeOutcome } from './account-admin.js';
export { D1AddedAccounts } from './added-accounts.js';
export type { AddOutcome, RemoveOutcome } from './added-accounts.js';
export { D1PageProtection } from './page-protection.js';
export { D1HiddenVersions } from './hidden-versions.js';
export type {
  HidingOutcome,
  PageVersions,
  ReadingOutcome,
  VersionInRange,
} from './hidden-versions.js';
export type { ProtectionOutcome } from './page-protection.js';
export { D1PhotoRepository } from './photo-repository.js';
export { changePhoto, cleanUpPhotos, remakePhotoSizes, storePhoto } from './photo-store.js';
export type { NewPhotoDetails, PhotoStoreDeps } from './photo-store.js';
export { correctPhoto } from './photo-details.js';
export type { PhotoCorrectionResult } from './photo-details.js';
export { D1AnswerRepository } from './answer-repository.js';
export { answerQuestion, changeAnswer } from './answers.js';
export { D1Reports } from './reports.js';
export type { DecisionOutcome } from './reports.js';
export { D1QuestionRepository } from './question-repository.js';
export { askQuestion, changeQuestion } from './questions.js';
export { importQuestions } from './question-import.js';
export type { QuestionImportResult } from './question-import.js';
export { checkExternalLinks } from './link-checks.js';
export type { LinkNetwork } from './link-fetcher.js';
export { D1VocabularyRepository } from './vocabulary-repository.js';
export { VocabularyConflictError } from './vocabulary-repository.js';
export type { VocabularyChange } from './vocabulary-repository.js';
export { D1RenderQueue } from './render-queue.js';
export { addEntries, moveEntry, retireEntry, saveEntry } from './vocabulary-admin.js';
export type { VocabularyDeps } from './vocabulary-admin.js';
export { REBUILD_CRON } from './site-rebuild.js';
export { bootstrapInstance } from './bootstrap.js';
export type { BootstrapInput, BootstrapResult } from './bootstrap.js';
export type { Account, Session } from './accounts.js';
export { DevMailbox, isLocalHostname } from './mail.js';
export type { MailMessage, Mailer } from './mail.js';
export type { WorkerOptions } from './session.js';
export type {
  TitleSyncResult,
  PublishDeps,
  Reviewer,
  RevisionInput,
  RevisionOptions,
  RevisionResult,
} from './publish.js';

/**
 * Creates the Worker for an instance. Fails fast if the instance config is invalid.
 * `options.mailer` sends sign-in links. See `WorkerOptions`. The scheduled handler renders the
 * pages that wait in the queue, and checks some links to other sites. It runs only if the instance
 * has a cron trigger. With the trigger `REBUILD_CRON`, it only carries on a rebuild that an admin
 * started.
 */
export function createWorker(
  config: GazetteerConfig,
  options: WorkerOptions = {},
): ExportedHandler<Env> {
  const problems = validateConfig(config);
  if (problems.length) throw new Error(`Invalid gazetteer config:\n- ${problems.join('\n- ')}`);
  const app = createApp(config, options);
  return {
    fetch: (request, env, ctx) => app.fetch(request, env, ctx),
    scheduled: async (controller, env) => {
      const onlyRebuild = controller.cron === REBUILD_CRON;
      const hasRebuild = await new D1SiteRebuild(env.DB).hasWork(new Date());
      if (onlyRebuild && !hasRebuild) return;
      const assets = await readAssets(env);
      const deps = await createPublishDeps(env, config, {
        origin: config.site.origin,
        cache: edgeCache(),
        ...(assets ? { assets } : {}),
      });
      let limit = RENDERS_PER_SCHEDULED_RUN;
      if (hasRebuild && !assets)
        console.error(
          'The update of all pages waits for the next run, because assets/manifest.json could not be read. Without it, no page would have its stylesheet.',
        );
      else if (hasRebuild) {
        const work = continueRebuild(env.DB, deps, { time: REBUILD_TIME_IN_JOB });
        if (onlyRebuild) await work;
        // It renders pages too, and both together could make too many calls in one run.
        else
          limit = await work.then(
            () => 0,
            (error: unknown) => {
              console.error('the rebuild stopped, and the next job goes on', error);
              return RENDERS_PER_REQUEST;
            },
          );
      }
      if (onlyRebuild) return;
      const waiting = await renderQueued(deps, { limit });
      if (waiting) console.warn(`${waiting} pages still wait for a render`);
      await cleanUpPhotos(deps);
      await warnAboutMissingPrivacyPage(env.DB, config).catch((error: unknown) =>
        console.error('looking for the privacy page failed', error),
      );
      // Last, because these wait for other servers.
      await refreshSearchEngines(env, config, new Date());
      // A rebuild takes most of the time that a run has, and links can wait.
      if (hasRebuild) return;
      const network = options.linkNetwork ?? (env.LOCAL_DEV === 'true' ? null : internet());
      await checkExternalLinks(env.DB, config, network).catch((error: unknown) =>
        console.error('checking the links to other sites failed', error),
      );
    },
  };
}
