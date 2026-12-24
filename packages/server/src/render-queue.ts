import type { QueuedTarget, RenderTarget } from '@local-gazetteer/core';
import { StalePlanError } from '@local-gazetteer/core';

/**
 * The time that a request has to render the pages it took from the queue. Until it is over,
 * no other request takes them. It doubles with each attempt, so a page that always fails is
 * tried less and less often.
 */
export const FIRST_RETRY_MS = 5 * 60 * 1000;
const LAST_RETRY_MS = 24 * 60 * 60 * 1000;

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
           attempts = excluded.attempts, retry_at = excluded.retry_at`,
      )
      .bind(
        JSON.stringify(targets.map(({ key, target }) => ({ key, target }))),
        heldUntil === undefined ? 0 : 1,
        heldUntil ?? 0,
      );
  }

  /**
   * Takes the next pages to render, those with the fewest attempts first, with the site
   * version to render them with. The pages stay in the queue until `settle`, and another call
   * does not get them too. The attempt counts from here, so a page that stops the Worker does
   * not come back at once either. With `early`, pages that failed before do not have to wait
   * for their next attempt. Pages in their first attempt do, because a request can be
   * rendering them right now.
   */
  async take(
    limit: number,
    now: Date,
    { early = false } = {},
  ): Promise<{ version: number; targets: QueuedTarget[] }> {
    const [taken, version] = await this.db.batch([
      this.db
        .prepare(
          `UPDATE render_queue SET attempts = attempts + 1,
             retry_at = ?1 + MIN(?2 * (1 << MIN(attempts, 20)), ?3)
           WHERE id IN (SELECT id FROM render_queue WHERE retry_at <= ?1 OR (?4 AND attempts <> 1)
             ORDER BY attempts, id LIMIT ?5)
           RETURNING id, key, target, attempts`,
        )
        .bind(now.getTime(), FIRST_RETRY_MS, LAST_RETRY_MS, early ? 1 : 0, limit),
      siteVersionStatement(this.db),
    ]);
    return {
      version: versionIn(version),
      targets: ((taken?.results ?? []) as QueueRow[])
        .sort((a, b) => a.attempts - b.attempts || a.id - b.id)
        .map((r) => ({ key: r.key, target: JSON.parse(r.target) as RenderTarget })),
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

  /** How many pages wait, without those that a request renders right now for the first time. */
  async count(now: Date): Promise<number> {
    const row = await this.db
      .prepare('SELECT COUNT(*) AS n FROM render_queue WHERE attempts <> 1 OR retry_at <= ?')
      .bind(now.getTime())
      .first<{ n: number }>();
    return row?.n ?? 0;
  }
}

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
