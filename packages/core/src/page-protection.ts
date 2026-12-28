import { checkReason } from './accounts.js';
import type { PageRules } from './moderation.js';

/** What moderators see and decide about protected pages (decision 0023). */

/** A time when someone started or stopped protecting a page, from the audit log. */
export interface ProtectionChange extends PageRules {
  actorName: string;
  at: string;
  reason: string;
}

export interface PageProtection extends PageRules {
  slug: string;
  title: string;
  /**
   * Another one after every change, so an old form is noticed. Empty for a page that nobody ever
   * protected.
   */
  version: string;
}

export interface ProtectedPage {
  slug: string;
  title: string;
  /** Who protected the page, when and why. Null if the audit log does not say. */
  change: ProtectionChange | null;
}

export type ProtectionEditResult =
  { ok: true; needsApproval: boolean; reason: string } | { ok: false; errors: string[] };

/** Checks what a moderator sent for a page. `input` is "true" to protect it, or "false". */
export function checkProtectionEdit(
  page: PageRules,
  input: string,
  reasonInput: string,
): ProtectionEditResult {
  const errors: string[] = [];
  if (input !== 'true' && input !== 'false') errors.push('choose whether to protect this page');
  else if ((input === 'true') === page.needsApproval)
    errors.push(
      page.needsApproval ? 'this page is protected already' : 'this page is not protected now',
    );
  const { reason, errors: reasonErrors } = checkReason(reasonInput, 'moderators');
  errors.push(...reasonErrors);
  return errors.length
    ? { ok: false, errors }
    : { ok: true, needsApproval: input === 'true', reason };
}
