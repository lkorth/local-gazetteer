import type { ModerationConfig } from './config.js';
import type { RevisionStatus, TrustLevel } from './page.js';

export interface AuthorStanding {
  trustLevel: TrustLevel;
  /** Published edits so far, not counting the one being decided. */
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

export function canReview(trustLevel: TrustLevel): boolean {
  return trustLevel !== 'new';
}
