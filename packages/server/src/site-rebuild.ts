import type { GazetteerConfig } from '@local-gazetteer/core';
import { ALL_HTML_TAG, fnv1a, photoFilePaths, reportersOf, routesFor } from '@local-gazetteer/core';
import type { AssetManifest, SiteUpdate } from '@local-gazetteer/render';
import { readAssets } from './deps.js';
import type { Env } from './env.js';
import type { PublishDeps, RenderedPart } from './publish.js';
import {
  correctTitles,
  findWithoutSource,
  planRebuild,
  purge,
  removalTargets,
  removeStored,
  settleParts,
  storageWorks,
  tagsOfKey,
  takePart,
} from './publish.js';
import { StorageDownError } from './r2-html-store.js';
import { D1RenderQueue, FIRST_RETRY_MS, FIRST_TRIES } from './render-queue.js';

// A rebuild of the whole site in parts, for a Worker, whose requests have limits on time and on
// calls (decision 0033). `rebuildAll` does the same work in one call, for local scripts.

/** The action in the audit log for the press of the button. */
const REBUILD_ACTION = 'site.rebuild';

/**
 * The cron trigger that only carries on a rebuild, once a minute. Any other trigger does all the
 * work of the scheduled job. An instance without this one needs hours for a large site.
 */
export const REBUILD_CRON = '* * * * *';

/** Pages that a request takes at once. It can only stop between two parts. */
const PAGES_PER_PART = 100;

/** Pages of a rebuild that one request renders, if it has the time. */
export const PAGES_PER_REBUILD_RUN = 500;

/** Other pages of the queue that it renders first. */
const OTHER_PAGES_PER_RUN = 50;

/**
 * Calls to the Cache API that one request makes, for all its purges together. Workers allow 1,000.
 * The purge of a page takes one, and one more for each file if it is the page of a photo.
 */
const CACHE_CALLS_PER_RUN = 900;
const MOST_CACHE_CALLS_PER_PAGE = 1 + photoFilePaths('').length;

/** Stored pages that one request removes. */
const REMOVALS_PER_RUN = 300;

/**
 * How long a request starts new parts, in milliseconds. Work after an answer may take 30 seconds,
 * and so may the CPU time of a job that runs every minute. Most of the time is CPU time, and the
 * last part can take some seconds longer.
 */
export const REBUILD_TIME_AFTER_PRESS = 15_000;
export const REBUILD_TIME_IN_JOB = 20_000;

/** The steps, in their order. Each one can take several requests, except the first. */
type Step = 'queue' | 'pages' | 'search' | 'remove' | 'done';

interface RebuildRow {
  run: string;
  step: Step;
  version: number;
  total: number;
  search_after: string;
  look: string;
  finished_at: string | null;
  left: number;
  started_at: string | null;
  display_name: string | null;
}

type CurrentRow = Pick<RebuildRow, 'run' | 'step' | 'version' | 'search_after'> & {
  has_first_tries: number;
};

/** What a press of the button did. */
export type StartOutcome = 'started' | 'not-admin' | 'started-before';

/** The rebuild that runs, or the last one, in D1. */
export class D1SiteRebuild {
  constructor(private readonly db: D1Database) {}

  find(): Promise<RebuildRow | null> {
    return this.db
      .prepare(
        `SELECT r.*, (SELECT COUNT(*) ${FIRST_TRIES}) AS left, l.created_at AS started_at, u.display_name
         FROM site_rebuild r LEFT JOIN audit_log l ON l.id = r.run
         LEFT JOIN users u ON u.id = l.actor_id`,
      )
      .first<RebuildRow>();
  }

  /** Where the rebuild is, for the request that carries it on. It doesn't count the pages. */
  current(): Promise<CurrentRow | null> {
    return this.db
      .prepare(
        `SELECT run, step, version, search_after, EXISTS (SELECT 1 ${FIRST_TRIES}) AS has_first_tries
         FROM site_rebuild`,
      )
      .first<CurrentRow>();
  }

  async isRunning(): Promise<boolean> {
    const row = await this.db.prepare("SELECT 1 FROM site_rebuild WHERE step <> 'done'").first();
    return row !== null;
  }

  /** True if a rebuild runs, or if a page that failed in the last one is due again. */
  async hasWork(now: Date): Promise<boolean> {
    const row = await this.db
      .prepare(
        `SELECT EXISTS (SELECT 1 FROM site_rebuild WHERE step <> 'done')
           OR EXISTS (SELECT 1 FROM render_queue WHERE rebuild = 1 AND retry_at <= ?) AS has_work`,
      )
      .bind(now.getTime())
      .first<{ has_work: number }>();
    return row?.has_work === 1;
  }

  /**
   * Starts a rebuild, also in the middle of another one, and writes the audit row, in one
   * transaction. `after` is the run that the admin saw, or an empty text if there was none. So a
   * form that comes twice starts only one.
   */
  async start(
    after: string,
    by: { actorId: string; region: string | null; look: string; now: Date; newId: () => string },
  ): Promise<StartOutcome> {
    const run = by.newId();
    try {
      await this.db.batch([
        // The actor is NULL if the sender is no admin any more, and the target is NULL if there
        // was another start. The table refuses both, so the whole batch fails.
        this.db
          .prepare(
            `INSERT INTO audit_log (id, action, ip_region, created_at, actor_id, target)
             VALUES (?, ?, ?, ?,
               (SELECT id FROM users
                WHERE id = ? AND trust_level = 'admin' AND status = 'active'),
               (SELECT 'site' WHERE COALESCE((SELECT run FROM site_rebuild), '') = ?))`,
          )
          .bind(run, REBUILD_ACTION, by.region, by.now.toISOString(), by.actorId, after),
        this.db
          .prepare(
            `INSERT OR REPLACE INTO site_rebuild (id, run, step, look) VALUES (1, ?, 'queue', ?)`,
          )
          .bind(run, by.look),
      ]);
      return 'started';
    } catch (error) {
      const message = String(error);
      if (message.includes('audit_log.actor_id')) return 'not-admin';
      if (message.includes('audit_log.target')) return 'started-before';
      throw error;
    }
  }

  /**
   * Runs `statements` and then moves the rebuild on, in one transaction, if it is still at the
   * step of `row`. Another request can have done the step already, and then only the statements
   * without a condition of their own do anything.
   */
  async advance(
    row: Pick<RebuildRow, 'run' | 'step'>,
    change: string,
    values: readonly (string | number)[] = [],
    statements: readonly D1PreparedStatement[] = [],
  ): Promise<void> {
    await this.db.batch([
      ...statements,
      this.db
        .prepare(`UPDATE site_rebuild SET ${change} WHERE run = ? AND step = ?`)
        .bind(...values, row.run, row.step),
    ]);
  }

  /** The storage keys of every page in the queue, whatever asked for it. */
  async queuedKeys(): Promise<Set<string>> {
    const { results } = await this.db
      .prepare('SELECT key FROM render_queue')
      .all<{ key: string }>();
    return new Set(results.map((r) => r.key));
  }
}

/**
 * A hash of what stored pages show from the build and from the configuration. If it differs from
 * the one of the last rebuild, stored pages are out of date. It doesn't notice a new version of the
 * templates. Scripts that only dynamic pages load, and settings that change no page, are left out.
 */
export function lookOf(config: GazetteerConfig, assets: AssetManifest): string {
  // JSON leaves out the keys whose value is undefined.
  const shownAssets = {
    ...assets,
    editorScript: undefined,
    visualScript: undefined,
    passkeyScript: undefined,
  };
  const shownConfig = {
    ...config,
    site: { ...config.site, contactEmail: undefined },
    // Without reports, pages have no link to report them.
    moderation: reportersOf(config) === 'off' ? 'no reports' : undefined,
    geoGate: undefined,
    checkExternalLinks: undefined,
  };
  return fnv1a(JSON.stringify([shownAssets, shownConfig]));
}

/** The same hash for the version that runs now, or null if its asset names can't be read. */
export async function currentLook(
  env: Pick<Env, 'ASSETS'>,
  config: GazetteerConfig,
): Promise<string | null> {
  const assets = await readAssets(env);
  return assets && lookOf(config, assets);
}

/**
 * The rebuild that runs, or the last one, as the admin pages show it. Null before the first. `look`
 * is null if nobody can tell now what pages should look like.
 */
export async function siteUpdateOf(
  db: D1Database,
  look: string | null,
): Promise<SiteUpdate | null> {
  const row = await new D1SiteRebuild(db).find();
  return (
    row && {
      run: row.run,
      isRunning: row.step !== 'done',
      total: row.total,
      left: row.left,
      startedAt: row.started_at,
      startedBy: row.display_name,
      finishedAt: row.finished_at,
      isOutdated: look !== null && row.look !== look,
    }
  );
}

/** Targets in one statement. D1 takes at most 2 MB for one value. */
const TARGETS_PER_STATEMENT = 5000;

export interface RebuildOptions {
  /** How long to start new parts, in milliseconds. */
  time: number;
  /** Most pages to render. */
  limit?: number;
  clock?: () => number;
}

/**
 * Carries on the rebuild that runs, for a while, and returns false if there is nothing to do. After
 * the rebuild, it tries the pages again that failed in it.
 *
 * Each step is safe to stop at any moment and to run twice, also by two requests at once: a page
 * leaves the queue only after it is rendered and purged, and every step moves on in the transaction
 * that ends it. The rules of decision 0016 keep every stored page from going back.
 */
export async function continueRebuild(
  db: D1Database,
  deps: PublishDeps,
  { time, limit = PAGES_PER_REBUILD_RUN, clock = Date.now }: RebuildOptions,
): Promise<boolean> {
  const rebuild = new D1SiteRebuild(db);
  if (!(await rebuild.hasWork(deps.now()))) return false;
  const end = clock() + time;
  await correctTitles(deps);
  const first = await rebuild.current();
  if (first?.step === 'queue') await queuePages(db, deps, rebuild, first);
  const run = new RebuildRun(deps, limit);
  try {
    // Edits come first.
    await run.renderEdits();
    while (!run.isDown && clock() < end) {
      const row = await rebuild.current();
      if (!row) break;
      if (row.step === 'pages' || row.step === 'done') {
        // Nothing may be in flight when the last step looks for pages without a source.
        if (row.step === 'pages' && !row.has_first_tries)
          await rebuild.advance(row, "step = 'search'");
        else if (!(await run.renderPages()) && !(await run.settle())) break;
        continue;
      }
      await run.settle();
      if (row.step === 'queue') await queuePages(db, deps, rebuild, row);
      else if (row.step === 'search') {
        const last = (await deps.repo.rebuildSearchIndex?.(row.search_after)) ?? null;
        if (last === null) await rebuild.advance(row, "step = 'remove'");
        // Another request can be further already.
        else await rebuild.advance(row, 'search_after = MAX(search_after, ?)', [last]);
      } else if (await run.removePages(rebuild, row)) {
        await rebuild.advance(row, "step = 'done', finished_at = ?", [deps.now().toISOString()]);
        break;
      } else break;
    }
  } finally {
    await run.settle();
  }
  return true;
}

/**
 * The work of one request, within its limits on pages and on calls to the Cache API. It purges the
 * rendered pages once, because a zone on the Free plan can purge only 5 times a minute.
 */
class RebuildRun {
  /** Rendered, but not purged yet. */
  private parts: RenderedPart[] = [];
  private cacheCalls = 0;
  /** True if storage is down, so that more work would only fail too. */
  isDown = false;

  constructor(
    private readonly deps: PublishDeps,
    /** How many pages of the rebuild it still renders. */
    private pagesLeft: number,
  ) {}

  async renderEdits(): Promise<void> {
    await this.render(OTHER_PAGES_PER_RUN, false);
  }

  /** Renders the next pages of the rebuild. Returns false if it can't take any. */
  async renderPages(): Promise<boolean> {
    if (this.isDown) return false;
    const taken = await this.render(Math.min(this.pagesLeft, PAGES_PER_PART), true);
    this.pagesLeft -= taken;
    return taken > 0;
  }

  /** Purges what it rendered and takes it off the queue. Returns false if there was nothing. */
  async settle(): Promise<boolean> {
    const { parts } = this;
    if (!parts.length) return false;
    this.parts = [];
    await settleParts(this.deps, parts, { onePurge: true });
    return true;
  }

  /** Removes stored pages that have no source any more. Returns false if it has to go on later. */
  async removePages(rebuild: D1SiteRebuild, { version }: CurrentRow): Promise<boolean> {
    const { deps } = this;
    const { html, queue } = deps;
    // The list of stored pages comes after the queue: a page that leaves the queue in between has a
    // higher version by then.
    const waiting = await rebuild.queuedKeys();
    const { stale } = await findWithoutSource({ html, version }, waiting);
    if (!stale.length) return true;
    const keys: string[] = [];
    for (const key of stale.slice(0, REMOVALS_PER_RUN)) {
      const calls = tagsOfKey(deps, key).length;
      if (this.cacheCalls + calls > CACHE_CALLS_PER_RUN) break;
      this.cacheCalls += calls;
      keys.push(key);
    }
    const until = deps.now().getTime() + FIRST_RETRY_MS;
    const held = await queue.holdForRemoval(removalTargets(deps, keys), until);
    const { removed, notRemoved } = await removeStored(
      { html, version },
      keys.filter((key) => !held.taken.has(key)),
    );
    for (const { key, reason } of notRemoved) console.error(`removing ${key} failed`, reason);
    this.isDown =
      notRemoved.some(({ reason }) => reason instanceof StorageDownError) ||
      (notRemoved.length > 0 && !removed.length && !(await storageWorks(deps)));
    const purged =
      !removed.length ||
      (await purge(deps, [ALL_HTML_TAG, ...removed.flatMap((key) => tagsOfKey(deps, key))]));
    const failed = notRemoved.map(({ key }) => key);
    // While storage is down, this step stays and finds the pages again.
    await queue.settle(
      held.version,
      [...(purged ? removed : []), ...(this.isDown ? failed : [])],
      [...(purged ? [] : removed), ...(this.isDown ? [] : failed)],
    );
    return !this.isDown && keys.length === stale.length;
  }

  private async render(most: number, rebuild: boolean): Promise<number> {
    const room = Math.floor((CACHE_CALLS_PER_RUN - this.cacheCalls) / MOST_CACHE_CALLS_PER_PAGE);
    const limit = Math.min(most, room);
    const part = limit > 0 ? await takePart(this.deps, limit, { rebuild }) : null;
    if (!part) return 0;
    this.cacheCalls += part.tags.length;
    const { results } = part;
    // So few failures can also come from the pages themselves.
    if (
      !part.isDown &&
      results.some((r) => r.isStorageError) &&
      !results.some((r) => r.stored || r.removed)
    )
      part.isDown = !(await storageWorks(this.deps));
    this.isDown ||= part.isDown;
    this.parts.push(part);
    return part.targets.length;
  }
}

/** The first step: every page of the site goes to the queue. */
async function queuePages(
  db: D1Database,
  deps: PublishDeps,
  rebuild: D1SiteRebuild,
  row: CurrentRow,
): Promise<void> {
  const { state, targets } = await planRebuild(deps);
  const routes = routesFor(deps.config);
  const queue = new D1RenderQueue(db);
  const queued = targets.map((target) => ({ key: routes.targetKey(target), target }));
  const parts = Array.from({ length: Math.ceil(queued.length / TARGETS_PER_STATEMENT) }, (_, i) =>
    queued.slice(i * TARGETS_PER_STATEMENT, (i + 1) * TARGETS_PER_STATEMENT),
  );
  // If another request did this step first, its pages can be rendered already.
  const condition = {
    sql: (run: string) =>
      `EXISTS (SELECT 1 FROM site_rebuild WHERE run = ${run} AND step = 'queue')`,
    value: row.run,
  };
  await rebuild.advance(
    row,
    `step = 'pages', version = ?, total = (SELECT COUNT(*) ${FIRST_TRIES})`,
    [state.version],
    [
      // An earlier rebuild can have left pages that the site doesn't have any more.
      queue.clearRebuildStatement(condition),
      ...parts.map((part) => queue.addForRebuildStatement(part, condition)),
    ],
  );
}
