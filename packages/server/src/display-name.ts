import type { QueuedTarget } from '@local-gazetteer/core';
import { StalePlanError, planNameRender, routesFor } from '@local-gazetteer/core';
import { NAME_ACTION, nameDetail } from './account-admin.js';
import type { Session } from './accounts.js';
import type { PublishDeps } from './publish.js';
import { RENDERS_PER_REQUEST, renderHeld } from './publish.js';
import {
  FIRST_RETRY_MS,
  isStalePlan,
  requireSiteVersion,
  siteVersionStatement,
  versionIn,
  withFreshPlan,
} from './render-queue.js';

export type StoredName =
  /** `waiting` has the storage keys of the pages that still show the old name. */
  | { status: 'changed'; waiting: string[] }
  /** Other changes kept coming in between. */
  | { status: 'busy' };

export type NameOutcome =
  | StoredName
  /** The account has this name already. */
  | { status: 'unchanged' }
  /** The session ended meanwhile: a sign-out, a suspension or its last day. */
  | { status: 'signed-out' };

/**
 * Runs the statements that give an account another display name, and queues the pages that show it, in
 * one transaction. Then this renders those pages, and no others. `statements` is called again if the
 * site changed meanwhile. It can return an outcome instead, and then nothing is stored.
 */
export async function storeName<Stop extends { status: string } = never>(
  db: D1Database,
  deps: PublishDeps,
  accountId: string,
  statements: (now: Date) => D1PreparedStatement[] | Promise<D1PreparedStatement[] | Stop>,
): Promise<StoredName | Stop> {
  const routes = routesFor(deps.config);

  const store = async (): Promise<
    Stop | { version: number; now: QueuedTarget[]; later: QueuedTarget[] }
  > => {
    const plannedAt = await deps.repo.siteVersion();
    const [photoIds, pages] = await Promise.all([
      deps.photos.publicIdsMadeBy(accountId),
      deps.photos.pagesNamingMaker(accountId),
    ]);
    const targets = planNameRender(routes, photoIds, pages).map((target): QueuedTarget => ({
      key: routes.targetKey(target),
      target,
    }));
    // Nobody waits for all the photos of someone who has many.
    const own = targets.slice(0, RENDERS_PER_REQUEST);
    const later = targets.slice(RENDERS_PER_REQUEST);
    const now = deps.now();
    const change = await statements(now);
    if (!Array.isArray(change)) return change;
    try {
      const results = await db.batch([
        requireSiteVersion(db, plannedAt),
        ...change,
        deps.queue.addStatement(own, now.getTime() + FIRST_RETRY_MS),
        deps.queue.addStatement(later),
        siteVersionStatement(db),
      ]);
      return { version: versionIn(results.at(-1)), now: own, later };
    } catch (error) {
      if (isStalePlan(error)) throw new StalePlanError({ cause: error });
      throw error;
    }
  };

  try {
    const stored = await withFreshPlan(store);
    if ('status' in stored) return stored;
    const waiting = await renderHeld(deps, stored.version, stored.now);
    return { status: 'changed', waiting: [...waiting, ...stored.later.map((t) => t.key)] };
  } catch (error) {
    if (error instanceof StalePlanError) return { status: 'busy' };
    throw error;
  }
}

/**
 * Gives the account of `session` another display name (decision 0022), and writes the old and the new
 * one to the audit log.
 *
 * Of two changes at the same moment, the later one wins, and its audit row starts from the name
 * that the earlier one left.
 */
export async function changeDisplayName(
  db: D1Database,
  deps: PublishDeps,
  session: Pick<Session, 'account' | 'idHash'>,
  name: string,
  region: string | null,
): Promise<NameOutcome> {
  const { id } = session.account;
  type Stop = { status: 'signed-out' } | { status: 'unchanged' };
  try {
    return await storeName<Stop>(db, deps, id, async (now) => {
      // A new name raises the site version. So if the transaction goes through, this is still the
      // name that it replaces.
      const before = await db
        .prepare('SELECT display_name FROM users WHERE id = ?')
        .bind(id)
        .first<string>('display_name');
      if (before === null) return { status: 'signed-out' };
      if (before === name) return { status: 'unchanged' };
      return [
        // The actor is NULL if the session is gone or over. The table refuses that, so the batch fails.
        db
          .prepare(
            `INSERT INTO audit_log (id, action, target, ip_region, created_at, detail, actor_id)
             VALUES (?, ?, ?, ?, ?, ?,
               (SELECT user_id FROM sessions WHERE id_hash = ? AND user_id = ? AND expires_at > ?))`,
          )
          .bind(
            deps.newId(),
            NAME_ACTION,
            id,
            region,
            now.toISOString(),
            JSON.stringify(nameDetail(before, name)),
            session.idHash,
            id,
            now.toISOString(),
          ),
        db.prepare('UPDATE users SET display_name = ? WHERE id = ?').bind(name, id),
      ];
    });
  } catch (error) {
    if (String(error).includes('audit_log.actor_id')) return { status: 'signed-out' };
    throw error;
  }
}
