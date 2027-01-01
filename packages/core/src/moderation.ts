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

/** What a page asks of the edits to it (decision 0023). */
export interface PageRules {
  /** True for a protected page: the edits of new and trusted accounts wait for a moderator. */
  needsApproval: boolean;
}

/** Decides whether a new revision goes live at once or waits in the review queue. */
export function decideRevisionStatus(
  author: AuthorStanding,
  moderation: ModerationConfig,
  page: PageRules,
): Extract<RevisionStatus, 'published' | 'pending'> | 'refused' {
  if (author.status === 'suspended') return 'refused';
  if (needsModerator(author.trustLevel, page)) return 'pending';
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
 * so already. It follows from `decideRevisionStatus`, so a page can promise the number, except for
 * edits of protected pages.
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

/** Moderators and admins choose the protected pages, and only they decide about edits of them. */
export function canProtectPages(trustLevel: TrustLevel): boolean {
  return trustLevel === 'moderator' || trustLevel === 'admin';
}

/** True if an edit of this page by such an account waits for a moderator or an admin. */
export function needsModerator(trustLevel: TrustLevel, page: PageRules): boolean {
  return page.needsApproval && !canProtectPages(trustLevel);
}

/** True if the account may review at all. `canReviewPage` decides about the edits of one page. */
export function canReview(trustLevel: TrustLevel): boolean {
  return trustLevel !== 'new';
}

/**
 * True if the visitor may read the text and the summary of an edit. Everyone reads one that went live
 * or waits for review. Nobody reads a hidden one, except on a page of its own
 * (`canReadHiddenVersions`). A rejected edit is often spam or abuse, and nobody reviews one whose author sent
 * a newer version, so only reviewers and the author read those. An edit that went live together with
 * newer changes was reviewed, so everyone can compare it with the result.
 */
export function canReadEdit(
  edit: {
    authorId: string;
    status: RevisionStatus;
    replaced?: boolean;
    combinedAs?: string;
    hidden?: boolean;
  },
  visitor: { id: string; trustLevel: TrustLevel } | null,
): boolean {
  if (edit.hidden) return false;
  if (edit.combinedAs || (edit.status !== 'rejected' && !edit.replaced)) return true;
  return visitor !== null && (canReview(visitor.trustLevel) || visitor.id === edit.authorId);
}

/** True if the account may approve and reject edits of this page. */
export function canReviewPage(trustLevel: TrustLevel, page: PageRules): boolean {
  return canReview(trustLevel) && !needsModerator(trustLevel, page);
}
