import type { GazetteerConfig } from '@local-gazetteer/core';
import {
  canHideVersions,
  canModeratePhotos,
  canModerateQuestions,
  canReadReports,
} from '@local-gazetteer/core';
import type { Moderation } from '@local-gazetteer/render';
import type { Account } from './accounts.js';
import {
  mayManageAccounts,
  mayManageTags,
  mayManageVocabulary,
  mayProtectPages,
  mayRebuildSite,
  mayReview,
} from './accounts.js';
import { D1AnswerRepository } from './answer-repository.js';
import { checksLinks } from './link-checks.js';
import { D1ExternalLinks } from './link-repository.js';
import { D1PageRepository } from './d1-repository.js';
import { D1PhotoRepository } from './photo-repository.js';
import { D1QuestionRepository } from './question-repository.js';
import { D1Reports } from './reports.js';
import { D1VocabularyRepository } from './vocabulary-repository.js';

/**
 * What the account may do under `/admin` and what waits there, or null if it may do nothing. If the
 * counting fails, the parts are there without a number, because the menu must not stop a page.
 */
export async function moderationFor(
  db: D1Database,
  config: GazetteerConfig,
  account: Account,
): Promise<Moderation | null> {
  if (!mayReview(account)) return null;
  const count = (counted: Promise<number>) =>
    counted.catch((error: unknown) => {
      console.error('counting what waits for moderation failed', error);
      return null;
    });
  const protectsPages = mayProtectPages(account);
  const photos = new D1PhotoRepository(db);
  const questions = new D1QuestionRepository(db);
  const [
    waitingEdits,
    waitingPhotos,
    waitingCorrections,
    waitingQuestions,
    waitingAnswers,
    questionsNeedingEdit,
    brokenLinks,
    waitingTags,
    openReports,
  ] = await Promise.all([
    count(new D1PageRepository(db).countPendingRevisions({ withoutProtected: !protectsPages })),
    count(photos.countWaiting()),
    count(photos.countWaitingCorrections(account.id)),
    count(questions.countWaiting()),
    count(new D1AnswerRepository(db).countWaiting()),
    count(questions.countNeedingEdit()),
    checksLinks(config) ? count(new D1ExternalLinks(db).countBroken()) : undefined,
    mayManageTags(account) ? count(new D1VocabularyRepository(db).countProposedTags()) : undefined,
    canReadReports(account.trustLevel) ? count(new D1Reports(db).count()) : undefined,
  ]);
  return {
    waitingEdits,
    waitingPhotos,
    waitingCorrections,
    waitingQuestions,
    waitingAnswers,
    questionsNeedingEdit,
    ...(brokenLinks === undefined ? {} : { brokenLinks }),
    ...(waitingTags === undefined ? {} : { waitingTags }),
    ...(openReports === undefined ? {} : { openReports }),
    protectsPages,
    moderatesPhotos: canModeratePhotos(account.trustLevel),
    moderatesQuestions: canModerateQuestions(account.trustLevel),
    hidesVersions: canHideVersions(account.trustLevel),
    managesVocabulary: mayManageVocabulary(account),
    managesAccounts: mayManageAccounts(account),
    updatesSite: mayRebuildSite(account),
  };
}
