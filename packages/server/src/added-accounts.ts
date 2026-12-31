import type { AddedAccount, AddedEmailStatus, AddedLevel, TrustLevel } from '@local-gazetteer/core';

/** The action in the audit log when someone whom an admin added makes their account. */
export const ADDED_ACTION = 'account.added';

/** What the audit log keeps about that. `entry` is the target of the row from the adding. */
export interface AddedDetail {
  addedAs: AddedLevel;
  entry: string;
}

/** What happened when an admin added an address or removed one. Only `done` wrote anything. */
export type AddOutcome =
  | 'done'
  /** The address has an account, maybe since a moment ago. */
  | 'has-account'
  /** An admin added it before. */
  | 'added-before'
  /** The person who sent the form is no longer an active admin. */
  | 'not-admin';
export type RemoveOutcome =
  | 'done'
  /** The person made their account, or another admin was faster. */
  | 'gone'
  | 'not-admin';

interface AddedRow {
  id: string;
  email: string;
  trust_level: AddedLevel;
  added_by: string;
  added_by_name: string;
  added_by_level: TrustLevel;
  added_by_status: string;
  created_at: string;
  email_status: AddedEmailStatus;
  attempt: number;
}

const SELECT = `SELECT a.id, a.email, a.trust_level, a.added_by, a.created_at, a.email_status,
    a.attempt, u.display_name AS added_by_name, u.trust_level AS added_by_level,
    u.status AS added_by_status
  FROM added_accounts a JOIN users u ON u.id = a.added_by`;

/**
 * NULL if the sender is no longer an active admin. The audit log refuses that, so the whole batch
 * fails. An `INSERT` or a `DELETE` that matches no row would not fail.
 */
const ACTIVE_ADMIN = `(SELECT id FROM users
  WHERE id = ? AND trust_level = 'admin' AND status = 'active')`;

interface By {
  actorId: string;
  region: string | null;
  now: Date;
  newId: () => string;
}

/**
 * The people whom an admin added and who haven't signed in yet (decision 0030). When one of them
 * does, `D1AccountRepository.createAccount` gives the account its role, and a trigger removes the
 * entry in the same transaction.
 */
export class D1AddedAccounts {
  constructor(private readonly db: D1Database) {}

  /** All of them, newest first. */
  async list(): Promise<AddedAccount[]> {
    const { results } = await this.db
      .prepare(`${SELECT} ORDER BY a.created_at DESC, a.id`)
      .all<AddedRow>();
    return results.map(toAdded);
  }

  async findByEmail(email: string): Promise<AddedAccount | null> {
    const row = await this.db.prepare(`${SELECT} WHERE a.email = ?`).bind(email).first<AddedRow>();
    return row && toAdded(row);
  }

  async has(id: string): Promise<boolean> {
    const row = await this.db.prepare('SELECT 1 FROM added_accounts WHERE id = ?').bind(id).first();
    return row !== null;
  }

  /** The account that someone made from this entry, or null. */
  accountOf(id: string): Promise<{ id: string; displayName: string } | null> {
    return this.db
      .prepare(
        `SELECT u.id, u.display_name AS displayName FROM audit_log l JOIN users u ON u.id = l.target
         WHERE l.action = ? AND json_extract(l.detail, '$.entry') = ?`,
      )
      .bind(ADDED_ACTION, id)
      .first();
  }

  /** Adds an address and writes the audit row, in one transaction. The email is sent after it. */
  async add(
    entry: { id: string; email: string; trustLevel: AddedLevel },
    by: By,
  ): Promise<AddOutcome> {
    const at = by.now.toISOString();
    try {
      await this.db.batch([
        this.audit('added-account.add', entry.id, by, { trustLevel: entry.trustLevel }),
        this.db
          .prepare(
            `INSERT INTO added_accounts (id, email, trust_level, added_by, created_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .bind(entry.id, entry.email, entry.trustLevel, by.actorId, at),
      ]);
      return 'done';
    } catch (error) {
      const message = String(error);
      if (message.includes('audit_log.actor_id')) return 'not-admin';
      // From the trigger `added_accounts_have_no_account`.
      if (message.includes('this address has an account')) return 'has-account';
      if (message.includes('added_accounts.email')) return 'added-before';
      throw error;
    }
  }

  /** Removes an entry and writes the audit row, in one transaction. */
  async remove(id: string, by: By): Promise<RemoveOutcome> {
    try {
      await this.db.batch([
        this.audit('added-account.remove', id, by, null),
        this.db.prepare('DELETE FROM added_accounts WHERE id = ?').bind(id),
      ]);
      return 'done';
    } catch (error) {
      const message = String(error);
      if (message.includes('audit_log.actor_id')) return 'not-admin';
      if (message.includes('audit_log.target')) return 'gone';
      throw error;
    }
  }

  /**
   * Starts another try to send the email, for an entry whose email isn't known to be sent. Returns
   * what to send, or null if someone else was faster or the sender is no longer an active admin. One
   * statement checks and counts, so of two tries at the same moment only one goes on.
   */
  startEmail(
    id: string,
    attempt: number,
    actorId: string,
  ): Promise<Pick<AddedAccount, 'id' | 'email' | 'attempt'> | null> {
    return this.db
      .prepare(
        `UPDATE added_accounts SET attempt = attempt + 1, email_status = 'sending'
         WHERE id = ? AND attempt = ? AND email_status <> 'sent' AND ${ACTIVE_ADMIN} IS NOT NULL
         RETURNING id, email, attempt`,
      )
      .bind(id, attempt, actorId)
      .first();
  }

  /** Keeps what became of a try to send the email, unless a later try has started. */
  async finishEmail(id: string, attempt: number, status: 'sent' | 'failed'): Promise<void> {
    await this.db
      .prepare('UPDATE added_accounts SET email_status = ? WHERE id = ? AND attempt = ?')
      .bind(status, id, attempt)
      .run();
  }

  /** The audit row of a change to an entry. For a removal, the entry has to be there. */
  private audit(
    action: 'added-account.add' | 'added-account.remove',
    id: string,
    by: By,
    detail: { trustLevel: AddedLevel } | null,
  ): D1PreparedStatement {
    const target =
      action === 'added-account.add' ? '?' : '(SELECT id FROM added_accounts WHERE id = ?)';
    return this.db
      .prepare(
        `INSERT INTO audit_log (id, action, ip_region, created_at, detail, actor_id, target)
         VALUES (?, ?, ?, ?, ?, ${ACTIVE_ADMIN}, ${target})`,
      )
      .bind(
        by.newId(),
        action,
        by.region,
        by.now.toISOString(),
        detail && JSON.stringify(detail),
        by.actorId,
        id,
      );
  }
}

function toAdded(row: AddedRow): AddedAccount {
  return {
    id: row.id,
    email: row.email,
    trustLevel: row.trust_level,
    addedBy: {
      id: row.added_by,
      displayName: row.added_by_name,
      isAdmin: row.added_by_level === 'admin' && row.added_by_status === 'active',
    },
    createdAt: row.created_at,
    emailStatus: row.email_status,
    attempt: row.attempt,
  };
}
