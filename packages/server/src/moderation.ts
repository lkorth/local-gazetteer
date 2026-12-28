import type { Moderation } from '@local-gazetteer/render';
import type { Account } from './accounts.js';
import {
  mayManageAccounts,
  mayManageTags,
  mayManageVocabulary,
  mayProtectPages,
  mayReview,
} from './accounts.js';
import { D1PageRepository } from './d1-repository.js';
import { D1VocabularyRepository } from './vocabulary-repository.js';

/**
 * What the account may do under `/admin` and what waits there, or null if it may do nothing. If the
 * counting fails, the parts are there without a number, because the menu must not stop a page.
 */
export async function moderationFor(db: D1Database, account: Account): Promise<Moderation | null> {
  if (!mayReview(account)) return null;
  const count = (counted: Promise<number>) =>
    counted.catch((error: unknown) => {
      console.error('counting what waits for moderation failed', error);
      return null;
    });
  const protectsPages = mayProtectPages(account);
  const [waitingEdits, waitingTags] = await Promise.all([
    count(new D1PageRepository(db).countPendingRevisions({ withoutProtected: !protectsPages })),
    mayManageTags(account) ? count(new D1VocabularyRepository(db).countProposedTags()) : undefined,
  ]);
  return {
    waitingEdits,
    ...(waitingTags === undefined ? {} : { waitingTags }),
    protectsPages,
    managesVocabulary: mayManageVocabulary(account),
    managesAccounts: mayManageAccounts(account),
  };
}
