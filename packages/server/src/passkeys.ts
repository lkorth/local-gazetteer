import type { Passkey } from '@local-gazetteer/core';
import { MAX_PASSKEYS, PASSKEY_CHALLENGE_TTL_MS, expiresAt } from '@local-gazetteer/core';
import type { Account } from './accounts.js';
import { toAccount } from './accounts.js';
import type { PasskeyOwner, VerifiedPasskey } from './webauthn.js';

/** What a challenge is for. An answer to one kind never counts for the other. */
export type ChallengePurpose = 'sign-in' | 'add';

/** A challenge and the browser that asked for it. */
export interface BoundChallenge {
  challenge: string;
  purpose: ChallengePurpose;
  /** SHA-256 of a secret that only this browser has. */
  browserHash: string;
}

/** Who did something and when, for the audit log. */
export interface Actor {
  accountId: string;
  region: string | null;
  now: Date;
}

export type AddOutcome =
  | 'added'
  /** This credential id is stored already, for this account or for another one. */
  | 'taken'
  /** The account has `MAX_PASSKEYS`. */
  | 'full'
  /** The session ended meanwhile: a sign-out, a suspension or its age. */
  | 'signed-out'
  /** The account has no email address any more. */
  | 'no-email';

/** A stored passkey with everything that a sign-in needs. */
export interface StoredPasskey {
  id: string;
  credentialId: string;
  publicKey: Uint8Array<ArrayBuffer>;
  signCount: number;
  /** The user handle that the passkey has to send. */
  handle: string | null;
  account: Account;
}

/** Expired challenges that one request deletes, so that no request cleans up a whole flood. */
const CLEANUP_ROWS = 100;

interface PasskeyRow {
  id: string;
  name: string;
  rp_id: string;
  created_at: string;
  last_used_at: string | null;
}

const PASSKEY_COLUMNS = 'id, name, rp_id, created_at, last_used_at';

/** Passkeys and their challenges in D1 (decision 0019). */
export class D1PasskeyRepository {
  constructor(private readonly db: D1Database) {}

  async startChallenge(input: BoundChallenge, now: Date): Promise<void> {
    await this.db.batch([
      this.db
        .prepare(
          `DELETE FROM passkey_challenges WHERE challenge IN
           (SELECT challenge FROM passkey_challenges WHERE expires_at <= ? LIMIT ?)`,
        )
        .bind(now.toISOString(), CLEANUP_ROWS),
      this.db
        .prepare(
          `INSERT INTO passkey_challenges (challenge, purpose, browser_hash, expires_at)
           VALUES (?, ?, ?, ?)`,
        )
        .bind(
          input.challenge,
          input.purpose,
          input.browserHash,
          expiresAt(now, PASSKEY_CHALLENGE_TTL_MS),
        ),
    ]);
  }

  /**
   * Uses up a challenge. False if this browser has no such challenge, or if it expired or was
   * answered before. One statement, so two requests cannot both use it.
   */
  async takeChallenge(input: BoundChallenge, now: Date): Promise<boolean> {
    const { meta } = await this.db
      .prepare(
        `DELETE FROM passkey_challenges
         WHERE challenge = ? AND purpose = ? AND browser_hash = ? AND expires_at > ?`,
      )
      .bind(input.challenge, input.purpose, input.browserHash, now.toISOString())
      .run();
    return meta.changes === 1;
  }

  /** The passkeys of an account, oldest first. */
  async list(accountId: string): Promise<Passkey[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${PASSKEY_COLUMNS} FROM credentials WHERE user_id = ? ORDER BY created_at, id`,
      )
      .bind(accountId)
      .all<PasskeyRow>();
    return results.map(toPasskey);
  }

  /** One passkey, or null if this account has none with this id. */
  async find(accountId: string, id: string): Promise<Passkey | null> {
    const row = await this.db
      .prepare(`SELECT ${PASSKEY_COLUMNS} FROM credentials WHERE user_id = ? AND id = ?`)
      .bind(accountId, id)
      .first<PasskeyRow>();
    return row && toPasskey(row);
  }

  /**
   * What a browser has to know to make a passkey for this host name. The first call gives the
   * account its handle: `newHandle`. Null if the account has no email address or is suspended, as
   * in the trigger `credentials_need_an_account`.
   */
  async owner(
    account: Account,
    relyingPartyId: string,
    newHandle: string,
  ): Promise<PasskeyOwner | null> {
    // One statement, so two requests get the same handle.
    const row = await this.db
      .prepare(
        `UPDATE users SET passkey_handle = COALESCE(passkey_handle, ?)
         WHERE id = ? AND status = 'active' AND trim(COALESCE(email, '')) <> ''
         RETURNING passkey_handle, email`,
      )
      .bind(newHandle, account.id)
      .first<{ passkey_handle: string; email: string }>();
    if (!row) return null;
    const { results } = await this.db
      .prepare('SELECT credential_id, transports FROM credentials WHERE user_id = ? AND rp_id = ?')
      .bind(account.id, relyingPartyId)
      .all<{ credential_id: string; transports: string }>();
    return {
      handle: row.passkey_handle,
      email: row.email,
      displayName: account.displayName,
      passkeys: results.map((r) => ({
        credentialId: r.credential_id,
        transports: JSON.parse(r.transports) as string[],
      })),
    };
  }

  /**
   * Whether to offer the account a passkey after a sign-in with a link. An account that has or
   * had a passkey has answered, because `add` notes that.
   */
  async isOfferOpen(accountId: string): Promise<boolean> {
    const row = await this.db
      .prepare('SELECT 1 FROM users WHERE id = ? AND passkey_offer_answered_at IS NULL')
      .bind(accountId)
      .first();
    return row !== null;
  }

  /** Notes that the account wants no passkey, so that no browser offers one again. */
  async declineOffer(accountId: string, now: Date): Promise<void> {
    await this.db
      .prepare(
        `UPDATE users SET passkey_offer_answered_at = ?
         WHERE id = ? AND passkey_offer_answered_at IS NULL AND status = 'active'`,
      )
      .bind(now.toISOString(), accountId)
      .run();
  }

  /**
   * Stores a passkey and its audit row, and notes that the account needs no offer any more, in one
   * transaction. The session has to exist at that moment. Otherwise a request that runs while
   * someone signs out other browsers could leave a passkey behind.
   */
  async add(
    passkey: VerifiedPasskey & { id: string; name: string; relyingPartyId: string },
    by: Actor,
    sessionHash: string,
  ): Promise<AddOutcome> {
    const at = by.now.toISOString();
    try {
      const [stored, , session] = await this.db.batch([
        this.db
          .prepare(
            `INSERT INTO credentials
             (id, credential_id, user_id, public_key, sign_count, transports, rp_id, name, created_at)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
             WHERE (SELECT COUNT(*) FROM credentials WHERE user_id = ?3) < ?10
               AND EXISTS (SELECT 1 FROM sessions WHERE id_hash = ?11 AND expires_at > ?9)`,
          )
          .bind(
            passkey.id,
            passkey.credentialId,
            by.accountId,
            passkey.publicKey,
            passkey.signCount,
            JSON.stringify(passkey.transports),
            passkey.relyingPartyId,
            passkey.name,
            at,
            MAX_PASSKEYS,
            sessionHash,
          ),
        this.auditIfOwned('account.add-passkey', passkey.id, by),
        this.db
          .prepare('SELECT 1 FROM sessions WHERE id_hash = ? AND expires_at > ?')
          .bind(sessionHash, at),
        this.db
          .prepare(
            `UPDATE users SET passkey_offer_answered_at = ?1
             WHERE id = ?2 AND passkey_offer_answered_at IS NULL
               AND EXISTS (SELECT 1 FROM credentials WHERE user_id = ?2 AND id = ?3)`,
          )
          .bind(at, by.accountId, passkey.id),
      ]);
      if (stored?.meta.changes === 1) return 'added';
      return session?.results.length ? 'full' : 'signed-out';
    } catch (error) {
      const message = String(error);
      if (message.includes('credentials.credential_id')) return 'taken';
      // From the trigger `credentials_need_an_account`. A suspended account has no session.
      if (message.includes('a passkey needs an active account')) return 'no-email';
      throw error;
    }
  }

  /** False if this account has no such passkey. */
  async rename(accountId: string, id: string, name: string): Promise<boolean> {
    const { meta } = await this.db
      .prepare('UPDATE credentials SET name = ? WHERE user_id = ? AND id = ?')
      .bind(name, accountId, id)
      .run();
    return meta.changes === 1;
  }

  /** Removes a passkey and writes its audit row. False if this account has no such passkey. */
  async remove(id: string, by: Actor): Promise<boolean> {
    const [, removed] = await this.db.batch([
      this.auditIfOwned('account.remove-passkey', id, by),
      this.db
        .prepare('DELETE FROM credentials WHERE user_id = ? AND id = ?')
        .bind(by.accountId, id),
    ]);
    return removed?.meta.changes === 1;
  }

  /**
   * The passkey that a browser signs in with, whoever it belongs to. One that was made for another
   * host name does not count. Browsers keep to that, but a key in software need not.
   */
  async findByCredentialId(
    credentialId: string,
    relyingPartyId: string,
  ): Promise<StoredPasskey | null> {
    const row = await this.db
      .prepare(
        `SELECT c.id AS passkey_id, c.credential_id, c.public_key, c.sign_count, u.passkey_handle,
           u.id, u.display_name, u.trust_level, u.status
         FROM credentials c JOIN users u ON u.id = c.user_id WHERE c.credential_id = ? AND c.rp_id = ?`,
      )
      .bind(credentialId, relyingPartyId)
      .first<{
        passkey_id: string;
        credential_id: string;
        public_key: number[];
        sign_count: number;
        passkey_handle: string | null;
        id: string;
        display_name: string;
        trust_level: string;
        status: string;
      }>();
    return (
      row && {
        id: row.passkey_id,
        credentialId: row.credential_id,
        publicKey: new Uint8Array(row.public_key),
        signCount: row.sign_count,
        handle: row.passkey_handle,
        account: toAccount(row),
      }
    );
  }

  /** Notes a sign-in. False if the passkey was removed meanwhile, so it must not count. */
  async recordUse(id: string, signCount: number, now: Date): Promise<boolean> {
    const { meta } = await this.db
      .prepare('UPDATE credentials SET sign_count = ?, last_used_at = ? WHERE id = ?')
      .bind(signCount, now.toISOString(), id)
      .run();
    return meta.changes === 1;
  }

  /** Writes an audit row if the account has the passkey at this point of the transaction. */
  private auditIfOwned(action: string, id: string, by: Actor): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO audit_log (id, actor_id, action, target, ip_region, created_at, detail)
         SELECT ?1, ?2, ?3, ?2, ?4, ?5, ?6
         WHERE EXISTS (SELECT 1 FROM credentials WHERE user_id = ?2 AND id = ?7)`,
      )
      .bind(
        crypto.randomUUID(),
        by.accountId,
        action,
        by.region,
        by.now.toISOString(),
        // Not the name, because people write personal things in names.
        JSON.stringify({ passkey: id }),
        id,
      );
  }
}

function toPasskey(row: PasskeyRow): Passkey {
  return {
    id: row.id,
    name: row.name,
    relyingPartyId: row.rp_id,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}
