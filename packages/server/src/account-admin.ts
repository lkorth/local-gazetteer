import type {
  AccountChange,
  AccountDetails,
  AccountEdit,
  AddedAs,
  NameChange,
  AccountStatus,
  AccountSummary,
  TrustLevel,
} from '@local-gazetteer/core';
import { ADDED_ACTION } from './added-accounts.js';

/** Owns the pages that the engine creates. Admins neither see it in lists nor change it. */
const SYSTEM_ACCOUNT_ID = 'system';

interface SummaryRow {
  id: string;
  display_name: string;
  trust_level: TrustLevel;
  status: AccountStatus;
  created_at: string;
  published_edits: number;
}

const SUMMARY_COLUMNS = `u.id, u.display_name, u.trust_level, u.status, u.created_at,
  (SELECT COUNT(*) FROM revisions r WHERE r.author_id = u.id AND r.status = 'published')
    AS published_edits`;

/** What an admin's change of an account did. Only `changed` wrote anything. */
export type ChangeOutcome =
  | 'changed'
  /** Someone changed the account after the admin opened the form. */
  | 'conflict'
  /** The change leaves the site with no active admin. */
  | 'only-admin'
  /** The person who sent the form is no longer an active admin. */
  | 'not-admin';

/** The accounts as admins see and change them (decision 0018). */
export class D1AccountAdmin {
  constructor(private readonly db: D1Database) {}

  /** Every admin and moderator, admins first. */
  async listStaff(): Promise<AccountSummary[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS} FROM users u
         WHERE u.trust_level IN ('admin', 'moderator') AND u.id <> ?
         -- In the order of the alphabet, 'admin' comes before 'moderator'.
         ORDER BY u.trust_level, u.display_name COLLATE NOCASE, u.id`,
      )
      .bind(SYSTEM_ACCOUNT_ID)
      .all<SummaryRow>();
    return results.map(toSummary);
  }

  /** The accounts below moderator, newest first. Removed ones are in no list. */
  async listOthers(limit: number, offset: number): Promise<AccountSummary[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS} FROM users u
         WHERE u.trust_level IN ('new', 'trusted') AND u.removed_at IS NULL
         ORDER BY u.created_at DESC, u.id DESC LIMIT ? OFFSET ?`,
      )
      .bind(limit, offset)
      .all<SummaryRow>();
    return results.map(toSummary);
  }

  /**
   * Accounts with this text in their name, or with exactly this email address. `instr`
   * instead of LIKE, because D1 limits the length of a LIKE pattern.
   */
  async search(query: string, limit: number): Promise<AccountSummary[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS} FROM users u
         WHERE (instr(lower(u.display_name), lower(?1)) > 0 OR u.email = ?1) AND u.id <> ?2
           AND u.removed_at IS NULL
         ORDER BY u.display_name COLLATE NOCASE, u.created_at, u.id LIMIT ?3`,
      )
      .bind(query, SYSTEM_ACCOUNT_ID, limit)
      .all<SummaryRow>();
    return results.map(toSummary);
  }

  /** One account, or null if it does not exist or is the system account. */
  async find(id: string): Promise<AccountDetails | null> {
    const row = await this.db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS}, u.email, u.version, u.removed_at,
           u.trust_level = 'admin' AND u.status = 'active'
             AND trim(COALESCE(u.email, '')) <> '' AND NOT EXISTS (
             SELECT 1 FROM users o WHERE o.id NOT IN (u.id, 'system') AND o.trust_level = 'admin'
               AND o.status = 'active' AND trim(COALESCE(o.email, '')) <> ''
           ) AS only_admin
         FROM users u WHERE u.id = ? AND u.id <> ?`,
      )
      .bind(id, SYSTEM_ACCOUNT_ID)
      .first<
        SummaryRow & {
          email: string | null;
          version: number;
          removed_at: string | null;
          only_admin: number;
        }
      >();
    return (
      row && {
        ...toSummary(row),
        email: row.email,
        version: row.version,
        onlyAdmin: row.only_admin === 1,
        removedAt: row.removed_at,
      }
    );
  }

  /**
   * The latest changes of roles and suspensions, newest first, of all accounts or of one. They
   * include the accounts that an admin added or removed.
   */
  listChanges(limit: number, accountId?: string): Promise<AccountChange[]> {
    return this.logged(
      ['account.role', 'account.status', 'account.make-admin', ADDED_ACTION, REMOVE_ACTION],
      limit,
      accountId,
    );
  }

  /**
   * The latest new display names of an account, newest first. They are a list of their own, because
   * people change their own names, and must not push out what the admins did.
   */
  async listNames(limit: number, accountId: string): Promise<AccountChange[]> {
    const changes = await this.logged([NAME_ACTION], limit, accountId);
    // The rows of a removed account have no names any more.
    return changes.filter((change) => change.edit !== null);
  }

  private async logged(
    actions: readonly string[],
    limit: number,
    accountId?: string,
  ): Promise<AccountChange[]> {
    const { results } = await this.db
      .prepare(
        `SELECT l.action, l.target, l.detail, l.created_at, l.actor_id, actor.display_name AS actor_name,
           target.display_name AS target_name
         FROM audit_log l
         JOIN users actor ON actor.id = l.actor_id
         JOIN users target ON target.id = l.target
         WHERE l.action IN (${actions.map(() => '?').join(', ')})
           ${accountId === undefined ? '' : 'AND l.target = ?'}
         ORDER BY l.created_at DESC, l.rowid DESC LIMIT ?`,
      )
      .bind(...actions, ...(accountId === undefined ? [] : [accountId]), limit)
      .all<ChangeRow>();
    return results.map(toChange);
  }

  /**
   * Changes the role or the status of an account and writes the audit row, in one
   * transaction. `account` is the account as the admin saw it.
   */
  async change(
    account: { id: string; version: number; trustLevel: TrustLevel; status: AccountStatus },
    edit: AccountEdit,
    by: { actorId: string; reason: string; region: string | null; now: Date; newId: () => string },
  ): Promise<ChangeOutcome> {
    const [action, column, value, detail] =
      'trustLevel' in edit
        ? ([
            'account.role',
            'trust_level',
            edit.trustLevel,
            { trustLevel: [account.trustLevel, edit.trustLevel], reason: by.reason },
          ] as const)
        : ([
            'account.status',
            'status',
            edit.status,
            { status: [account.status, edit.status], reason: by.reason },
          ] as const);
    try {
      await this.db.batch([
        // The actor is NULL if the sender is no longer an active admin, and the target is
        // NULL if the account changed or is removed. The table refuses both, so the whole batch fails. An
        // UPDATE that matches no row does not fail, so it cannot do this.
        this.db
          .prepare(
            `INSERT INTO audit_log (id, action, ip_region, created_at, detail, actor_id, target)
             VALUES (?, ?, ?, ?, ?,
               (SELECT id FROM users WHERE id = ? AND trust_level = 'admin' AND status = 'active'),
               (SELECT id FROM users WHERE id = ? AND version = ? AND removed_at IS NULL))`,
          )
          .bind(
            by.newId(),
            action,
            by.region,
            by.now.toISOString(),
            JSON.stringify(detail),
            by.actorId,
            account.id,
            account.version,
          ),
        this.db.prepare(`UPDATE users SET ${column} = ? WHERE id = ?`).bind(value, account.id),
      ]);
      return 'changed';
    } catch (error) {
      const message = String(error);
      if (message.includes('audit_log.actor_id')) return 'not-admin';
      if (message.includes('audit_log.target')) return 'conflict';
      // From the trigger `users_keep_an_admin`.
      if (message.includes('the last active admin stays')) return 'only-admin';
      throw error;
    }
  }
}

/** The action of a new display name in the audit log. */
export const NAME_ACTION = 'account.name';

/** The action of a removed account in the audit log. Its row has no details. */
export const REMOVE_ACTION = 'account.remove';

/** What the audit log keeps about a new display name. */
export const nameDetail = (before: string, after: string): NameChange => ({
  displayName: [before, after],
});

interface ChangeRow {
  action: string;
  target: string;
  detail: string | null;
  created_at: string;
  actor_id: string;
  actor_name: string;
  target_name: string;
}

function toSummary(row: SummaryRow): AccountSummary {
  return {
    id: row.id,
    displayName: row.display_name,
    trustLevel: row.trust_level,
    status: row.status,
    createdAt: row.created_at,
    publishedEdits: row.published_edits,
  };
}

function toChange(row: ChangeRow): AccountChange {
  const detail = JSON.parse(row.detail ?? '{}') as Partial<NameChange & AddedAs> & {
    trustLevel?: [TrustLevel, TrustLevel];
    status?: [AccountStatus, AccountStatus];
    reason?: string;
  };
  return {
    actorId: row.actor_id === SYSTEM_ACCOUNT_ID ? null : row.actor_id,
    actorName: row.actor_name,
    accountId: row.target,
    accountName: row.target_name,
    at: row.created_at,
    edit: detail.trustLevel
      ? { trustLevel: detail.trustLevel[1] }
      : detail.status
        ? { status: detail.status[1] }
        : detail.displayName
          ? { displayName: detail.displayName }
          : detail.addedAs
            ? { addedAs: detail.addedAs }
            : row.action === REMOVE_ACTION
              ? { removed: true }
              : null,
    previousLevel: detail.trustLevel?.[0] ?? null,
    reason: detail.reason ?? '',
  };
}
