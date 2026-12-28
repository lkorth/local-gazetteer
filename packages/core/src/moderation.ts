import type { ModerationConfig } from './config.js';
import type { RevisionStatus, TrustLevel } from './page.js';

export interface AuthorStanding {
  trustLevel: TrustLevel;
  /**
   * Published edits so far, not counting the one being decided. For an account that an admin
   * set back to new, only the edits since then.
   */
  publishedEditCount: number;
  status: 'active' | 'suspended';
}

/** Decides whether a new revision goes live at once or waits in the review queue. */
export function decideRevisionStatus(
  author: AuthorStanding,
  moderation: ModerationConfig,
): Extract<RevisionStatus, 'published' | 'pending'> | 'refused' {
  if (author.status === 'suspended') return 'refused';
  if (author.trustLevel !== 'new') return 'published';
  return author.publishedEditCount >= moderation.editsUntilTrusted ? 'published' : 'pending';
}

/** Automatic promotion: a `new` account becomes `trusted` after enough published edits. */
export function trustLevelAfterPublish(
  author: AuthorStanding,
  moderation: ModerationConfig,
): TrustLevel {
  if (author.trustLevel !== 'new') return author.trustLevel;
  return author.publishedEditCount + 1 >= moderation.editsUntilTrusted ? 'trusted' : 'new';
}

/**
 * How many more edits have to be published until the next one goes live at once. Zero if that is
 * so already. It follows from `decideRevisionStatus`, so a page can promise the number.
 */
export function editsStillNeeded(author: AuthorStanding, moderation: ModerationConfig): number {
  if (author.trustLevel !== 'new') return 0;
  return Math.max(0, moderation.editsUntilTrusted - author.publishedEditCount);
}

/** Areas, groups and place types shape the whole site, so only admins change them. */
export function canManageVocabulary(trustLevel: TrustLevel): boolean {
  return trustLevel === 'admin';
}

/** Admins decide who holds which role, and who is suspended (decision 0018). */
export function canManageAccounts(trustLevel: TrustLevel): boolean {
  return trustLevel === 'admin';
}

/** Moderators keep the list of tags in order. */
export function canManageTags(trustLevel: TrustLevel): boolean {
  return trustLevel === 'moderator' || trustLevel === 'admin';
}

export function canReview(trustLevel: TrustLevel): boolean {
  return trustLevel !== 'new';
}
