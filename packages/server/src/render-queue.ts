import type { QueuedTarget, RenderTarget } from '@local-gazetteer/core';
import { StalePlanError } from '@local-gazetteer/core';

/**
 * The time that a request has to render the pages it took from the queue. Until it is over,
 * no other request takes them. It doubles with each attempt, so a page that always fails is
 * tried less and less often.
 */
export const FIRST_RETRY_MS = 5 * 60 * 1000;
const LAST_RETRY_MS = 24 * 60 * 60 * 1000;

/** When a statement applies: SQL with one value, whose parameter it gets. */
export interface QueueCondition {
  sql: (parameter: string) => string;
  value: string;
}

/** A page that a request took from the queue, with the number of this attempt. */
export type TakenTarget = QueuedTarget & { attempts: number };

interface QueueRow {
  id: number;
  key: string;
  target: string;
  attempts: number;
}

/**
 * The pages in D1 that a publish or a change to the vocabulary made stale and that are not
 * rendered yet (decision 0016). The change writes them in its own transaction, so they are
 * rendered later even if its request stops halfway.
 *
 * Each page carries the site version from the moment it was queued, and a request names the
 * version that it rendered with. A page only leaves the queue for a version that is as high,
 * so a request can never take off a page that was queued after it read the version.
 */
export class D1RenderQueue {
  constructor(private readonly db: D1Database) {}

  /**
   * The statement that queues pages, to run in one batch with the change, after everything
   * that raises the site version. With `heldUntil`, the request of the change renders them
   * itself, and others leave them alone until then.
   */
  addStatement(targets: readonly QueuedTarget[], heldUntil?: number): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO render_queue (key, target, version, attempts, retry_at)
         SELECT value ->> 'key', value -> 'target', (SELECT version FROM site_version), ?2, ?3
         FROM json_each(?1) WHERE true
         ON CONFLICT (key) DO UPDATE SET target = excluded.target, version = excluded.version,
           attempts = excluded.attempts, retry_at = excluded.retry_at, rebuild = 0`,
      )
      .bind(
        JSON.stringify(targets.map(({ key, target }) => ({ key, target }))),
        heldUntil === undefined ? 0 : 1,
        heldUntil ?? 0,
      );
  }

  /**
   * The statement that queues pages for a rebuild of the site, if `condition` holds. A page that
   * waits already goes on waiting for its own reason, but one that failed before is tried again.
   */
  addForRebuildStatement(
    targets: readonly QueuedTarget[],
    condition: QueueCondition,
  ): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO render_queue (key, target, version, rebuild)
         SELECT value ->> 'key', value -> 'target', (SELECT version FROM site_version), 1
         FROM json_each(?1) WHERE ${condition.sql('?2')}
         ON CONFLICT (key) DO UPDATE SET attempts = 0, retry_at = 0 WHERE attempts > 1`,
      )
      .bind(JSON.stringify(targets.map(({ key, target }) => ({ key, target }))), condition.value);
  }

  /** The statement that takes the pages of earlier rebuilds off the queue, if `condition` holds. */
  clearRebuildStatement(condition: QueueCondition): D1PreparedStatement {
    return this.db
      .prepare(`DELETE FROM render_queue WHERE rebuild = 1 AND ${condition.sql('?1')}`)
      .bind(condition.value);
  }

  /**
   * Queues pages that a rebuild is about to remove, and returns the site version for `settle`. The
   * request holds them until `heldUntil`. If it stops before the purge, a later attempt purges them.
   * `taken` has the pages that someone else has queued by now. They belong to that request.
   */
  async holdForRemoval(
    targets: readonly QueuedTarget[],
    heldUntil: number,
  ): Promise<{ version: number; taken: Set<string> }> {
    const [added, version] = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO render_queue (key, target, version, rebuild, attempts, retry_at)
           SELECT value ->> 'key', value -> 'target', (SELECT version FROM site_version), 1, 1, ?2
           FROM json_each(?1) WHERE true ON CONFLICT (key) DO NOTHING
           RETURNING key`,
        )
        .bind(JSON.stringify(targets.map(({ key, target }) => ({ key, target }))), heldUntil),
      siteVersionStatement(this.db),
    ]);
    const own = new Set(((added?.results ?? []) as { key: string }[]).map((r) => r.key));
    const taken = new Set(targets.map((t) => t.key).filter((key) => !own.has(key)));
    return { version: versionIn(version), taken };
  }

  /**
   * Takes the next pages to render, those with the fewest attempts first, with the site
   * version to render them with. The pages stay in the queue until `settle`, and another call
   * does not get them too. The attempt counts from here, so a page that stops the Worker does
   * not come back at once either. With `early`, pages that failed before do not have to wait
   * for their next attempt. Pages in their first attempt do, because a request can be
   * rendering them right now.
   *
   * The pages that only a rebuild asked for come only with `rebuild`, and then no others do. So an
   * edit never waits behind them, also if they failed before.
   */
  async take(
    limit: number,
    now: Date,
    { early = false, rebuild = false } = {},
  ): Promise<{ version: number; targets: TakenTarget[] }> {
    const [taken, version] = await this.db.batch([
      this.db
        .prepare(
          `UPDATE render_queue SET attempts = attempts + 1,
             retry_at = ?1 + MIN(?2 * (1 << MIN(attempts, 20)), ?3)
           WHERE id IN (SELECT id FROM render_queue
             WHERE rebuild = ?6 AND (retry_at <= ?1 OR (?4 AND attempts <> 1))
             ORDER BY attempts, id LIMIT ?5)
           RETURNING id, key, target, attempts`,
        )
        .bind(now.getTime(), FIRST_RETRY_MS, LAST_RETRY_MS, early ? 1 : 0, limit, rebuild ? 1 : 0),
      siteVersionStatement(this.db),
    ]);
    return {
      version: versionIn(version),
      targets: ((taken?.results ?? []) as QueueRow[])
        .sort((a, b) => a.attempts - b.attempts || a.id - b.id)
        .map((r) => ({
          key: r.key,
          target: JSON.parse(r.target) as RenderTarget,
          attempts: r.attempts,
        })),
    };
  }

  /**
   * Takes the pages with the keys `finished` off the queue, except those that a change after
   * `version` asked for. An unfinished page stays. After its first attempt, the next publish
   * or scheduled job tries it again. Later attempts wait, as `take` decided. A page in
   * `skipped` was not tried at all, so its attempt does not count and it need not wait.
   */
  async settle(
    version: number,
    finished: readonly string[],
    unfinished: readonly string[] = [],
    skipped: readonly string[] = [],
  ): Promise<void> {
    // A row with a higher version belongs to a later change, whose request can hold it.
    const rows = 'key IN (SELECT value FROM json_each(?1)) AND version <= ?2';
    await this.db.batch([
      this.db
        .prepare(`DELETE FROM render_queue WHERE ${rows}`)
        .bind(JSON.stringify(finished), version),
      this.db
        .prepare(`UPDATE render_queue SET retry_at = 0 WHERE ${rows} AND attempts <= 1`)
        .bind(JSON.stringify(unfinished), version),
      this.db
        .prepare(
          `UPDATE render_queue SET attempts = MAX(attempts - 1, 0), retry_at = 0 WHERE ${rows}`,
        )
        .bind(JSON.stringify(skipped), version),
    ]);
  }

  /** Queues pages and takes none off. */
  async add(targets: readonly QueuedTarget[]): Promise<void> {
    await this.addStatement(targets).run();
  }

  /**
   * After a full rebuild with `version`: queues the pages in `unfinished`, and takes every
   * other page off, except those that a later change asked for and those in `keep`.
   */
  async settleRebuild(
    version: number,
    unfinished: readonly QueuedTarget[],
    keep: readonly string[],
  ): Promise<void> {
    await this.db.batch([
      this.addStatement(unfinished),
      this.db
        .prepare(
          `DELETE FROM render_queue WHERE version <= ?1
             AND key NOT IN (SELECT value FROM json_each(?2))`,
        )
        .bind(version, JSON.stringify([...unfinished.map((t) => t.key), ...keep])),
    ]);
  }

  /**
   * How many pages wait, without those that a request renders right now for the first time. With
   * `rebuild`, the pages that only a rebuild asked for count too, also while a request renders them.
   */
  async count(now: Date, { rebuild = false } = {}): Promise<number> {
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM render_queue
         WHERE (rebuild = 0 AND (attempts <> 1 OR retry_at <= ?1)) OR (rebuild = 1 AND ?2)`,
      )
      .bind(now.getTime(), rebuild ? 1 : 0)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }
}

/**
 * SQL for the pages of a rebuild that are untried or in their first attempt. `settle` clears the
 * time of a first attempt that failed, so a page with a time is still being rendered, or its request
 * stopped.
 */
export const FIRST_TRIES = `FROM render_queue
  WHERE rebuild = 1 AND attempts <= 1 AND (attempts = 0 OR retry_at > 0)`;

/** Reads the site version, also as the last statement of a batch. See `versionIn`. */
export function siteVersionStatement(db: D1Database): D1PreparedStatement {
  return db.prepare('SELECT version FROM site_version');
}

/** The site version in the result of `siteVersionStatement`. */
export function versionIn(result: D1Result | undefined): number {
  const [row] = (result?.results ?? []) as { version: number }[];
  if (!row) throw new Error('The database has no site version. Apply the migrations.');
  return row.version;
}

/**
 * The first statement of a change whose stale pages were worked out from the site version
 * `plannedAt`. It fails the batch if the site has another version by now, because the list of
 * pages can then be incomplete. `isStalePlan` recognizes the error.
 */
export function requireSiteVersion(db: D1Database, plannedAt: number): D1PreparedStatement {
  // Adds a second row 1, which the primary key refuses.
  return db
    .prepare('INSERT INTO site_version SELECT * FROM site_version WHERE version <> ?')
    .bind(plannedAt);
}

export function isStalePlan(error: unknown): boolean {
  return /UNIQUE constraint failed: site_version/i.test(String(error));
}

/** How often a change works out its pages again before it gives up. */
const PLAN_TRIES = 20;

/**
 * Runs `attempt`, which works out the stale pages of a change and stores both, and runs it
 * again each time the site changed in between. Another change went live every time, so this
 * only takes long on a site that changes many times per second.
 */
export async function withFreshPlan<T>(attempt: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof StalePlanError) || tries === PLAN_TRIES) throw error;
    }
  }
}
