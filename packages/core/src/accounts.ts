import type { TrustLevel } from './page.js';

/** What admins see and decide about accounts (decision 0018). */

/** Every trust level, from the fewest rights to the most. */
export const TRUST_LEVELS = [
  'new',
  'trusted',
  'moderator',
  'admin',
] as const satisfies readonly TrustLevel[];

export type AccountStatus = 'active' | 'suspended';

/** An account in a list. It has no email address, because a list does not need it. */
export interface AccountSummary {
  id: string;
  displayName: string;
  trustLevel: TrustLevel;
  status: AccountStatus;
  createdAt: string;
  publishedEdits: number;
}

export interface AccountDetails extends AccountSummary {
  email: string | null;
  /** Rises with every change of the role or the status, so an old form is noticed. */
  version: number;
  /** True if no other active admin exists. Then the role and the status must stay. */
  onlyAdmin: boolean;
}

/** One value that an admin changes. */
export type AccountEdit = { trustLevel: TrustLevel } | { status: AccountStatus };

/** The display name before and after its owner changed it (decision 0022). */
export interface NameChange {
  displayName: readonly [before: string, after: string];
}

/** A past change of a role, a status or a name, from the audit log. */
export interface AccountChange {
  /** Null for the system account, which has no page. */
  actorId: string | null;
  actorName: string;
  accountId: string;
  accountName: string;
  at: string;
  /** Null for the first admin, whom the bootstrap command made. */
  edit: AccountEdit | NameChange | null;
  /** The role before the change. Null if the role did not change or is not known. */
  previousLevel: TrustLevel | null;
  /** Empty for a new name, because nobody has to explain that. */
  reason: string;
}

/** Why an account changed is one or two sentences. */
export const MAX_REASON_LENGTH = 500;

/** The reason as it is stored. Browsers send line breaks as CRLF, but count them as one. */
export function normalizeReason(input: string): string {
  return input.replace(/\r\n?/g, '\n').trim();
}

/**
 * The levels an account can get. A suspended account is never promoted, so it keeps its
 * level or gets a lower one.
 */
export function assignableLevels(account: {
  trustLevel: TrustLevel;
  status: AccountStatus;
}): readonly TrustLevel[] {
  return account.status === 'active'
    ? TRUST_LEVELS
    : TRUST_LEVELS.slice(0, TRUST_LEVELS.indexOf(account.trustLevel) + 1);
}

export type AccountEditResult =
  { ok: true; edit: AccountEdit; reason: string } | { ok: false; errors: string[] };

/** Checks what an admin sent for an account: a new role or a new status, with a reason. */
export function checkAccountEdit(
  account: { trustLevel: TrustLevel; status: AccountStatus },
  input: { trustLevel: string } | { status: string },
  reasonInput: string,
): AccountEditResult {
  const errors: string[] = [];
  let edit: AccountEdit | null = null;
  if ('trustLevel' in input) {
    const trustLevel = TRUST_LEVELS.find((level) => level === input.trustLevel);
    if (!trustLevel) errors.push('choose a role');
    else if (trustLevel === account.trustLevel)
      errors.push('this account has that role already. Choose another one');
    else if (!assignableLevels(account).includes(trustLevel))
      errors.push('a suspended account cannot get more rights. Lift the suspension first');
    else edit = { trustLevel };
  } else if (input.status !== 'active' && input.status !== 'suspended')
    errors.push('choose to suspend the account or to lift the suspension');
  else if (input.status === account.status)
    errors.push(
      account.status === 'active'
        ? 'this account is not suspended'
        : 'this account is suspended already',
    );
  else edit = { status: input.status };

  const reason = normalizeReason(reasonInput);
  if (!reason) errors.push('give a reason, so that other admins understand the change');
  else if (reason.length > MAX_REASON_LENGTH)
    errors.push(`a reason has at most ${MAX_REASON_LENGTH} characters`);
  return edit && !errors.length ? { ok: true, edit, reason } : { ok: false, errors };
}
