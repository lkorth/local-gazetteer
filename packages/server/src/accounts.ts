import type { AuthorStanding, ModerationConfig, TrustLevel } from '@local-gazetteer/core';
import {
  RATE_LIMITS,
  canManageAccounts,
  canManageTags,
  canManageVocabulary,
  canProtectPages,
  canReview,
  trustLevelAfterPublish,
} from '@local-gazetteer/core';
import { ADDED_ACTION } from './added-accounts.js';

/** A signed-in person, as the editor and the review queue need them. */
export interface Account {
  id: string;
  displayName: string;
  trustLevel: TrustLevel;
  status: 'active' | 'suspended';
}

export interface Session {
  account: Account;
  /** Forms that change state send this back. */
  csrfToken: string;
  idHash: string;
  /** The sign-in. */
  createdAt: string;
  expiresAt: string;
}

export interface SignInToken {
  email: string;
  expiresAt: string;
  usedAt: string | null;
}

export interface AuditEntry {
  id: string;
  actorId: string;
  action: string;
  target: string;
  region: string | null;
  createdAt: string;
  /** What changed. Never personal data, except the display names in `display-name.ts`. */
  detail?: Record<string, unknown>;
}

interface AccountRow {
  id: string;
  display_name: string;
  trust_level: string;
  status: string;
}

const ACCOUNT_COLUMNS = 'u.id, u.display_name, u.trust_level, u.status';

/** True if the account may review. Edits of protected pages also need `mayProtectPages`. */
export function mayReview(account: Account): boolean {
  return account.status === 'active' && canReview(account.trustLevel);
}

/** True if the account may protect pages, and approve and reject the edits of protected ones. */
export function mayProtectPages(account: Account): boolean {
  return account.status === 'active' && canProtectPages(account.trustLevel);
}

/** True if the account may change the areas, the groups and the place types. */
export function mayManageVocabulary(account: Account): boolean {
  return account.status === 'active' && canManageVocabulary(account.trustLevel);
}

/** True if the account may change roles and suspend accounts. */
export function mayManageAccounts(account: Account): boolean {
  return account.status === 'active' && canManageAccounts(account.trustLevel);
}

/** True if the account may have the site render all of its pages again. */
export function mayRebuildSite(account: Account): boolean {
  return account.status === 'active' && account.trustLevel === 'admin';
}

/** True if the account may approve, rename, alias and reject tags. */
export function mayManageTags(account: Account): boolean {
  return account.status === 'active' && canManageTags(account.trustLevel);
}

/** Accounts, sessions, sign-in tokens and the audit log in D1. */
export class D1AccountRepository {
  constructor(private readonly db: D1Database) {}

  async findByEmail(email: string): Promise<Account | null> {
    const row = await this.db
      .prepare(`SELECT ${ACCOUNT_COLUMNS} FROM users u WHERE u.email = ?`)
      .bind(email)
      .first<AccountRow>();
    return row ? toAccount(row) : null;
  }

  /** The account as it is now. The one in a session is from the start of the request. */
  async find(id: string): Promise<Account | null> {
    const row = await this.db
      .prepare(`SELECT ${ACCOUNT_COLUMNS} FROM users u WHERE u.id = ?`)
      .bind(id)
      .first<AccountRow>();
    return row ? toAccount(row) : null;
  }

  /**
   * Makes an account, and writes the sign-up to the audit log. If an admin added the address
   * (decision 0030), it gets the role that the admin chose, and the log says that too. A trigger
   * removes the entry. All of it is one transaction, so an admin who removes the address or the
   * account at the same moment comes before it or after it. Throws a UNIQUE error if the address
   * has an account.
   *
   * With `onlyIfAdded`, for someone who can't make an account otherwise, this returns null and
   * writes nothing if the address isn't added, or isn't any more.
   */
  async createAccount(input: {
    id: string;
    displayName: string;
    email: string;
    signupRegion: string | null;
    createdAt: string;
    onlyIfAdded?: boolean;
  }): Promise<Account | null> {
    const [, created] = await this.db.batch<{ trust_level: TrustLevel }>([
      this.db
        .prepare(
          `INSERT INTO audit_log (id, actor_id, action, target, created_at, detail)
           SELECT ?, added_by, ?, ?, ?, json_object('addedAs', trust_level, 'entry', id)
           FROM added_accounts WHERE email = ?`,
        )
        .bind(crypto.randomUUID(), ADDED_ACTION, input.id, input.createdAt, input.email),
      this.db
        .prepare(
          `INSERT INTO users (id, display_name, email, trust_level, status, signup_region, created_at)
           SELECT ?1, ?2, ?3,
             COALESCE((SELECT trust_level FROM added_accounts WHERE email = ?3), 'new'),
             'active', ?4, ?5
           WHERE ?6 = 0 OR EXISTS (SELECT 1 FROM added_accounts WHERE email = ?3)
           RETURNING trust_level`,
        )
        .bind(
          input.id,
          input.displayName,
          input.email,
          input.signupRegion,
          input.createdAt,
          input.onlyIfAdded ? 1 : 0,
        ),
      // Writes nothing if there is no new account.
      this.db
        .prepare(
          `INSERT INTO audit_log (id, actor_id, action, target, ip_region, created_at)
           SELECT ?, id, 'account.signup', id, signup_region, created_at FROM users WHERE id = ?`,
        )
        .bind(crypto.randomUUID(), input.id),
    ]);
    const trustLevel = created?.results[0]?.trust_level;
    return trustLevel
      ? { id: input.id, displayName: input.displayName, trustLevel, status: 'active' }
      : null;
  }

  /** What moderation needs to decide whether this account's next edit goes live. */
  async standing(account: Account): Promise<{ id: string } & AuthorStanding> {
    const row = await this.db
      .prepare(
        // Edits from before an admin set the account back to new do not count.
        `SELECT COUNT(*) - (SELECT edits_before_new FROM users WHERE id = ?1) AS n
         FROM revisions WHERE author_id = ?1 AND status = 'published'`,
      )
      .bind(account.id)
      .first<{ n: number }>();
    return {
      id: account.id,
      trustLevel: account.trustLevel,
      status: account.status,
      publishedEditCount: row?.n ?? 0,
    };
  }

  /**
   * Call after one of the account's edits went live. Promotes a new account to trusted
   * once it has enough published edits.
   */
  async recordPublishedEdit(accountId: string, moderation: ModerationConfig): Promise<void> {
    const row = await this.db
      .prepare(`SELECT ${ACCOUNT_COLUMNS}, u.version FROM users u WHERE u.id = ?`)
      .bind(accountId)
      .first<AccountRow & { version: number }>();
    if (!row) return;
    const standing = await this.standing(toAccount(row));
    // An admin set the account back to new after this edit, so the edit does not count.
    if (standing.publishedEditCount < 1) return;
    // `standing` already counts the edit that just went live.
    const level = trustLevelAfterPublish(
      { ...standing, publishedEditCount: standing.publishedEditCount - 1 },
      moderation,
    );
    // Only a new, active account is promoted. The version keeps a change that an admin made
    // meanwhile from being undone.
    if (level !== standing.trustLevel)
      await this.db
        .prepare(
          `UPDATE users SET trust_level = ?
           WHERE id = ? AND trust_level = 'new' AND status = 'active' AND version = ?`,
        )
        .bind(level, accountId, row.version)
        .run();
  }

  /**
   * Adds a session, and deletes the one it replaces in the same transaction. False, with nothing
   * changed, if the account is suspended, which a trigger decides.
   */
  async createSession(input: {
    idHash: string;
    accountId: string;
    csrfToken: string;
    createdAt: string;
    expiresAt: string;
    replacesIdHash?: string;
  }): Promise<boolean> {
    try {
      await this.db.batch([
        // Expired sessions of this account are of no use, so sign-in clears them.
        this.db
          .prepare('DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?')
          .bind(input.accountId, input.createdAt),
        this.db
          .prepare(
            'INSERT INTO sessions (id_hash, user_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
          )
          .bind(input.idHash, input.accountId, input.csrfToken, input.createdAt, input.expiresAt),
        this.db
          .prepare('DELETE FROM sessions WHERE id_hash = ?')
          .bind(input.replacesIdHash ?? null),
      ]);
      return true;
    } catch (error) {
      // From the trigger `sessions_not_while_suspended`.
      if (String(error).includes('a suspended account gets no session')) return false;
      throw error;
    }
  }

  /** The session with this id hash, if it has not expired. */
  async findSession(idHash: string, now: Date): Promise<Session | null> {
    const row = await this.db
      .prepare(
        // A suspended account has no session, because triggers delete the ones it has and
        // refuse new ones. The status condition is a second guard.
        `SELECT ${ACCOUNT_COLUMNS}, s.csrf_token, s.created_at, s.expires_at
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.id_hash = ? AND s.expires_at > ? AND u.status = 'active'`,
      )
      .bind(idHash, now.toISOString())
      .first<AccountRow & { csrf_token: string; created_at: string; expires_at: string }>();
    return row
      ? {
          account: toAccount(row),
          csrfToken: row.csrf_token,
          idHash,
          createdAt: row.created_at,
          expiresAt: row.expires_at,
        }
      : null;
  }

  /**
   * Moves the end of a session to `end`, or leaves it if `end` is null. Returns the end that the
   * session has now, or null if the session is gone. This only updates a row that exists and has
   * not expired, so it never brings a session back. Of several requests at the same moment only
   * the first writes, because the others no longer find the end that they read.
   */
  async renewSession(session: Session, end: string | null, now: Date): Promise<string | null> {
    const at = now.toISOString();
    const read = this.db
      .prepare('SELECT expires_at FROM sessions WHERE id_hash = ? AND expires_at > ?')
      .bind(session.idHash, at);
    if (end === null) return read.first<string>('expires_at');
    const [, found] = await this.db.batch<{ expires_at: string }>([
      this.db
        .prepare(
          `UPDATE sessions SET expires_at = ?
           WHERE id_hash = ? AND expires_at = ? AND expires_at > ?`,
        )
        .bind(end, session.idHash, session.expiresAt, at),
      read,
    ]);
    return found?.results[0]?.expires_at ?? null;
  }

  async deleteSession(idHash: string): Promise<void> {
    await this.db.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(idHash).run();
  }

  /** How many other browsers the account is signed in with. */
  async countOtherSessions(session: Session, now: Date): Promise<number> {
    const count = await this.db
      .prepare(
        'SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND id_hash <> ? AND expires_at > ?',
      )
      .bind(session.account.id, session.idHash, now.toISOString())
      .first<number>('n');
    return count ?? 0;
  }

  /** Signs out every other browser of the account. If there is one, writes an audit row with it. */
  async endOtherSessions(session: Session, region: string | null, now: Date): Promise<void> {
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO audit_log (id, actor_id, action, target, ip_region, created_at)
           SELECT ?1, ?2, 'account.sign-out-others', ?2, ?3, ?4
           WHERE EXISTS (SELECT 1 FROM sessions WHERE user_id = ?2 AND id_hash <> ?5)`,
        )
        .bind(crypto.randomUUID(), session.account.id, region, now.toISOString(), session.idHash),
      this.db
        .prepare('DELETE FROM sessions WHERE user_id = ? AND id_hash <> ?')
        .bind(session.account.id, session.idHash),
    ]);
  }

  async findEmail(accountId: string): Promise<string | null> {
    return this.db
      .prepare('SELECT email FROM users WHERE id = ?')
      .bind(accountId)
      .first<string>('email');
  }

  /** When the oldest sign-in link to this address since `since` was made, or null. */
  async oldestSignInLinkSince(email: string, since: string): Promise<string | null> {
    return this.db
      .prepare(
        'SELECT MIN(created_at) AS oldest FROM email_tokens WHERE email = ? AND created_at > ?',
      )
      .bind(email, since)
      .first<string>('oldest');
  }

  /**
   * Stores a sign-in token. False, with nothing stored, if the address already has as many
   * tokens from after `staleBefore` as `signInPerEmail` allows. `unlimited` is only for links
   * that stay in the development mailbox. One statement counts and stores, so requests at the
   * same moment cannot pass the limit together.
   */
  async createSignInToken(input: {
    tokenHash: string;
    email: string;
    createdAt: string;
    expiresAt: string;
    staleBefore: string;
    unlimited?: boolean;
  }): Promise<boolean> {
    const [, stored] = await this.db.batch([
      // Tokens of this address from before `staleBefore` have expired, and the rate limit
      // no longer counts them, so they are of no use.
      this.db
        .prepare('DELETE FROM email_tokens WHERE email = ? AND created_at <= ?')
        .bind(input.email, input.staleBefore),
      this.db
        .prepare(
          `INSERT INTO email_tokens (token_hash, email, purpose, created_at, expires_at)
           SELECT ?1, ?2, 'sign-in', ?3, ?4
           WHERE ?5 IS NULL OR (SELECT COUNT(*) FROM email_tokens WHERE email = ?2) < ?5`,
        )
        .bind(
          input.tokenHash,
          input.email,
          input.createdAt,
          input.expiresAt,
          input.unlimited ? null : RATE_LIMITS.signInPerEmail.requests,
        ),
    ]);
    return stored?.meta.changes === 1;
  }

  async findSignInToken(tokenHash: string): Promise<SignInToken | null> {
    const row = await this.db
      .prepare('SELECT email, expires_at, used_at FROM email_tokens WHERE token_hash = ?')
      .bind(tokenHash)
      .first<{ email: string; expires_at: string; used_at: string | null }>();
    return row ? { email: row.email, expiresAt: row.expires_at, usedAt: row.used_at } : null;
  }

  /**
   * Uses a sign-in token, once. Returns its email address, or null if the token is unknown,
   * expired or already used. One statement, so two requests cannot both use it.
   */
  async useSignInToken(tokenHash: string, now: Date): Promise<string | null> {
    const iso = now.toISOString();
    const row = await this.db
      .prepare(
        `UPDATE email_tokens SET used_at = ?
         WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING email`,
      )
      .bind(iso, tokenHash, iso)
      .first<{ email: string }>();
    return row?.email ?? null;
  }

  async audit(entry: AuditEntry): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO audit_log (id, actor_id, action, target, ip_region, created_at, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        entry.id,
        entry.actorId,
        entry.action,
        entry.target,
        entry.region,
        entry.createdAt,
        entry.detail ? JSON.stringify(entry.detail) : null,
      )
      .run();
  }
}

export function toAccount(row: AccountRow): Account {
  return {
    id: row.id,
    displayName: row.display_name,
    trustLevel: row.trust_level as TrustLevel,
    status: row.status === 'suspended' ? 'suspended' : 'active',
  };
}

export function randomBytes(): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(32));
}

/** A random token for a cookie or a link: 32 bytes, base64url. */
export function randomToken(): string {
  const bytes = randomBytes();
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** SHA-256 of the text, as lowercase hex. Tokens are stored only as this hash. */
export async function sha256Hex(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

export function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
