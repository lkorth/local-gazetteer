import { REMOVED_NAME } from '@local-gazetteer/core';
import { NAME_ACTION, REMOVE_ACTION } from './account-admin.js';
import type { ChangeOutcome } from './account-admin.js';
import type { StoredName } from './display-name.js';
import { storeName } from './display-name.js';
import type { PublishDeps } from './publish.js';

/** As in `ChangeOutcome`. `conflict` is also the answer if someone removed the account before. */
export type RemovalOutcome = StoredName | { status: Exclude<ChangeOutcome, 'changed'> };

/**
 * Removes an account (decision 0040): everything that says who the person is, and every way to sign in.
 * The row stays without them, because what the person wrote and uploaded stays and points to it.
 * `account` is the account as the admin saw it.
 *
 * All of it is one transaction. A request that runs at the same moment finds no session, no sign-in
 * link and no active account after it, so it can't bring anything back.
 */
export async function removeAccount(
  db: D1Database,
  deps: PublishDeps,
  account: { id: string; version: number },
  by: { actorId: string; region: string | null },
): Promise<RemovalOutcome> {
  const { id, version } = account;
  try {
    return await storeName(db, deps, id, (now) => [
      // As in `D1AccountAdmin.change`, the table refuses a NULL, and then the whole batch fails.
      db
        .prepare(
          `INSERT INTO audit_log (id, action, ip_region, created_at, actor_id, target)
           VALUES (?, ?, ?, ?,
             (SELECT id FROM users WHERE id = ? AND trust_level = 'admin' AND status = 'active'),
             (SELECT id FROM users
              WHERE id = ? AND version = ? AND removed_at IS NULL AND id <> 'system'))`,
        )
        .bind(deps.newId(), REMOVE_ACTION, by.region, now.toISOString(), by.actorId, id, version),
      db
        .prepare('DELETE FROM email_tokens WHERE email = (SELECT email FROM users WHERE id = ?)')
        .bind(id),
      db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
      db.prepare('DELETE FROM credentials WHERE user_id = ?').bind(id),
      // The former names, and the region of the sign-up. The rows stay, with who and when.
      db
        .prepare(
          `UPDATE audit_log SET detail = NULL, ip_region = NULL
           WHERE target = ? AND action IN (?, 'account.signup')`,
        )
        .bind(id, NAME_ACTION),
      // No entry in `added_accounts` has the address of an account. Triggers make sure of that.
      db
        .prepare(
          `UPDATE users SET display_name = ?, email = NULL, trust_level = 'new',
             status = 'suspended', signup_region = NULL, passkey_handle = NULL,
             passkey_offer_answered_at = NULL, version = version + 1, removed_at = ?
           WHERE id = ?`,
        )
        .bind(REMOVED_NAME, now.toISOString(), id),
    ]);
  } catch (error) {
    const message = String(error);
    if (message.includes('audit_log.actor_id')) return { status: 'not-admin' };
    if (message.includes('audit_log.target')) return { status: 'conflict' };
    // From the trigger `users_keep_an_admin`.
    if (message.includes('the last active admin stays')) return { status: 'only-admin' };
    throw error;
  }
}
