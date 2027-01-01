import type { GazetteerConfig } from '@local-gazetteer/core';
import { validateConfig } from '@local-gazetteer/core';
import { createApp } from './app.js';
import { createPublishDeps } from './deps.js';
import { edgeCache } from './edit-routes.js';
import type { Env } from './env.js';
import { RENDERS_PER_SCHEDULED_RUN, renderQueued } from './publish.js';
import { cleanUpPhotos } from './photo-store.js';
import { refreshSearchEngines } from './search-engines.js';
import type { WorkerOptions } from './session.js';

export type { Env } from './env.js';
export { createApp } from './app.js';
export { D1PageRepository, D1UserRepository } from './d1-repository.js';
export { R2HtmlStore } from './r2-html-store.js';
export { CloudflareApiPurger, CompositePurger, LocalCachePurger } from './purge.js';
export { createPublishDeps, createPurger, loadAssets } from './deps.js';
export {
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
export { D1QuestionRepository } from './question-repository.js';
export { askQuestion, changeQuestion } from './questions.js';
export { importQuestions } from './question-import.js';
export type { QuestionImportResult } from './question-import.js';
export { D1VocabularyRepository } from './vocabulary-repository.js';
export { VocabularyConflictError } from './vocabulary-repository.js';
export type { VocabularyChange } from './vocabulary-repository.js';
export { D1RenderQueue } from './render-queue.js';
export { addEntries, moveEntry, retireEntry, saveEntry } from './vocabulary-admin.js';
export type { VocabularyDeps } from './vocabulary-admin.js';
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
 * pages that wait in the queue. It runs only if the instance has a cron trigger.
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
    scheduled: async (_controller, env) => {
      const deps = await createPublishDeps(env, config, {
        origin: config.site.origin,
        cache: edgeCache(),
      });
      const waiting = await renderQueued(deps, { limit: RENDERS_PER_SCHEDULED_RUN });
      if (waiting) console.warn(`${waiting} pages still wait for a render`);
      await cleanUpPhotos(deps);
      // Last, because it waits for other servers.
      await refreshSearchEngines(env, config, new Date());
    },
  };
}
