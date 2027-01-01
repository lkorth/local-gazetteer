import { normalizeEmail } from './auth.js';
import type { TrustLevel } from './page.js';

/** What admins see and decide about accounts (decisions 0018 and 0030). */

/**
 * The account that owns imported and seeded content. Migration 0001 creates it, and nobody can sign
 * in with it.
 */
export const SYSTEM_ACCOUNT_ID = 'system';

/**
 * What stands in place of the display name of a removed account (decision 0040). Display names are
 * not unique, so all removed accounts share it.
 */
export const REMOVED_NAME = 'Former editor';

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
  /** When an admin removed the account, or null. Nothing changes a removed account any more. */
  removedAt: string | null;
}

/** One value that an admin changes. */
export type AccountEdit = { trustLevel: TrustLevel } | { status: AccountStatus };

/** The display name before and after its owner changed it (decision 0022). */
export interface NameChange {
  displayName: readonly [before: string, after: string];
}

/** The role that an admin chose for someone who has made their account since (decision 0030). */
export interface AddedAs {
  addedAs: AddedLevel;
}

/** An admin removed the account (decision 0040). */
export interface Removal {
  removed: true;
}

/** A past change of an account, or how it began or ended, from the audit log. */
export interface AccountChange {
  /** Null for the system account, which has no page. */
  actorId: string | null;
  actorName: string;
  accountId: string;
  accountName: string;
  at: string;
  /** Null for the first admin, whom the bootstrap command made. */
  edit: AccountEdit | NameChange | AddedAs | Removal | null;
  /** The role before the change. Null if the role did not change or is not known. */
  previousLevel: TrustLevel | null;
  /** Empty for a new name, an added account and a removal, because nobody has to explain those. */
  reason: string;
}

/** Why an account or the rules of a page changed is one or two sentences. */
export const MAX_REASON_LENGTH = 500;

/** The reason as it is stored. Browsers send line breaks as CRLF, but count them as one. */
export function normalizeReason(input: string): string {
  return input.replace(/\r\n?/g, '\n').trim();
}

/** The reason as it is stored, and what is wrong with it. `readers` are the people who see it. */
export function checkReason(
  input: string,
  readers: 'admins' | 'moderators',
): { reason: string; errors: string[] } {
  const reason = normalizeReason(input);
  const errors = !reason
    ? [`Give a reason so other ${readers} understand the change.`]
    : reason.length > MAX_REASON_LENGTH
      ? [`Your reason must be ${MAX_REASON_LENGTH} characters or fewer.`]
      : [];
  return { reason, errors };
}

/** The same for a decision that needs no reason. */
export function checkOptionalReason(input: string): { reason: string; errors: string[] } {
  const reason = normalizeReason(input);
  return reason ? checkReason(reason, 'moderators') : { reason, errors: [] };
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
    if (!trustLevel) errors.push('Choose a role.');
    else if (trustLevel === account.trustLevel)
      errors.push('This account already has that role. Choose another one.');
    else if (!assignableLevels(account).includes(trustLevel))
      errors.push('A suspended account can’t get a higher role. Lift the suspension first.');
    else edit = { trustLevel };
  } else if (input.status !== 'active' && input.status !== 'suspended')
    errors.push('Choose to suspend the account or to lift the suspension.');
  else if (input.status === account.status)
    errors.push(
      account.status === 'active'
        ? 'This account isn’t suspended.'
        : 'This account is already suspended.',
    );
  else edit = { status: input.status };

  const { reason, errors: reasonErrors } = checkReason(reasonInput, 'admins');
  errors.push(...reasonErrors);
  return edit && !errors.length ? { ok: true, edit, reason } : { ok: false, errors };
}

/** The levels that an admin can choose for someone who has no account yet. */
export const ADDED_LEVELS = ['new', 'trusted'] as const satisfies readonly TrustLevel[];

export type AddedLevel = (typeof ADDED_LEVELS)[number];

/**
 * What became of the email that tells someone about their account. `sending` stays if the server
 * stopped before it knew, so then nobody can say whether the email went out.
 */
export type AddedEmailStatus = 'sending' | 'sent' | 'failed';

/** Someone whom an admin added and who hasn't signed in yet, so there is no account. */
export interface AddedAccount {
  /** Random. Forms and web addresses name the entry with it, never with the email address. */
  id: string;
  email: string;
  trustLevel: AddedLevel;
  addedBy: {
    id: string;
    displayName: string;
    /** False if they lost the role since, or if they are suspended. The entry stays. */
    isAdmin: boolean;
  };
  createdAt: string;
  emailStatus: AddedEmailStatus;
  /** Rises with each try to send the email, so two presses of a button send it once. */
  attempt: number;
}

export type NewAccountResult =
  { ok: true; email: string; trustLevel: AddedLevel } | { ok: false; errors: string[] };

/** Checks what an admin sent to add an account. The address gets the form that sign-in compares. */
export function checkNewAccount(input: { email: string; trustLevel: string }): NewAccountResult {
  const email = normalizeEmail(input.email);
  const trustLevel = ADDED_LEVELS.find((level) => level === input.trustLevel);
  if (email && trustLevel) return { ok: true, email, trustLevel };
  return {
    ok: false,
    errors: [
      ...(email ? [] : ['Enter a full email address, such as name@example.com.']),
      ...(trustLevel ? [] : ['Choose a role.']),
    ],
  };
}
