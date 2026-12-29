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

export type NameOutcome =
  /** `waiting` has the storage keys of the pages that still show the old name. */
  | { status: 'changed'; waiting: string[] }
  /** The account has this name already. */
  | { status: 'unchanged' }
  /** The session ended meanwhile: a sign-out, a suspension or its last day. */
  | { status: 'signed-out' }
  /** Other changes kept coming in between. */
  | { status: 'busy' };

/**
 * Gives the account of `session` another display name (decision 0022). One transaction stores the
 * name, writes the old and the new one to the audit log and queues the pages that show it. Then
 * this renders those pages, and no others.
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
  const routes = routesFor(deps.config);
  const { id } = session.account;

  const store = async (): Promise<
    NameOutcome | { version: number; now: QueuedTarget[]; later: QueuedTarget[] }
  > => {
    const plannedAt = await deps.repo.siteVersion();
    const [photoIds, pages] = await Promise.all([
      deps.photos.publicIdsMadeBy(id),
      deps.photos.pagesNamingMaker(id),
    ]);
    const targets = planNameRender(routes, photoIds, pages).map((target): QueuedTarget => ({
      key: routes.targetKey(target),
      target,
    }));
    // Someone with many photos does not wait for all of them.
    const own = targets.slice(0, RENDERS_PER_REQUEST);
    const later = targets.slice(RENDERS_PER_REQUEST);
    // A new name raises the site version. So if the transaction goes through, this is still the
    // name that it replaces.
    const before = await db
      .prepare('SELECT display_name FROM users WHERE id = ?')
      .bind(id)
      .first<string>('display_name');
    if (before === null) return { status: 'signed-out' };
    if (before === name) return { status: 'unchanged' };
    const now = deps.now();
    try {
      const results = await db.batch([
        requireSiteVersion(db, plannedAt),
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
        deps.queue.addStatement(own, now.getTime() + FIRST_RETRY_MS),
        deps.queue.addStatement(later),
        siteVersionStatement(db),
      ]);
      return { version: versionIn(results.at(-1)), now: own, later };
    } catch (error) {
      if (isStalePlan(error)) throw new StalePlanError({ cause: error });
      if (String(error).includes('audit_log.actor_id')) return { status: 'signed-out' };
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
