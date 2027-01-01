import type { BrokenLink, LinkHealth, LinkProblem } from '@local-gazetteer/core';
import { CHECK_AFTER_DISMISSAL, FAILURES_UNTIL_BROKEN } from '@local-gazetteer/core';
import { REACHABLE } from './d1-repository.js';

/** The action in the audit log for "This link works". */
const DISMISSAL_ACTION = 'link.works';

/**
 * After a job took a link, no other one takes it for this long, and none takes another link of the
 * same host. It is a little less than the hour between two jobs, which don't start to the second.
 */
export const HOLD_MS = 50 * 60 * 1000;

/** Pages named in the audit log and in the list, for a link that many pages use. */
const PAGES_IN_LOG = 10;
const PAGES_IN_LIST = 20;

/** A published text whose links nobody has looked at. */
export interface UnreadPage {
  slug: string;
  revisionId: string;
  source: string;
}

/** A link that a job took, with its state before the check. */
export interface TakenLink extends LinkHealth {
  id: string;
  address: string;
  /** When the job took it. `store` needs it. */
  takenAt: number;
}

interface LinkRow {
  id: string;
  address: string;
  failures: number;
  problem: LinkProblem | null;
  failing_since: number | null;
}

export type DismissalOutcome =
  | 'done'
  /** The link isn't in the list, for example because someone else said the same. */
  | 'not-listed'
  /** The account may not review any more. */
  | 'not-reviewer';

/**
 * The broken links and the pages that use them. A page that changed since the job read it is left
 * out, because the edit may have fixed the link. The job reads it again within the hour.
 */
const BROKEN = `FROM external_links l
  JOIN external_link_uses u ON u.link_id = l.id
  JOIN pages p ON p.slug = u.page_slug
  JOIN external_link_reads x ON x.page_slug = p.slug AND x.revision_id = p.current_revision_id
  WHERE l.failures >= ${FAILURES_UNTIL_BROKEN} AND ${REACHABLE}`;

/** The links to other sites in D1 (decision 0034). */
export class D1ExternalLinks {
  constructor(private readonly db: D1Database) {}

  /** The next pages after this slug whose current version nobody has read yet, at most `limit`. */
  async unreadPages(after: string, limit: number): Promise<UnreadPage[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.slug, r.id AS revisionId, r.source
         FROM pages p LEFT JOIN external_link_reads x ON x.page_slug = p.slug
         JOIN revisions r ON r.id = p.current_revision_id
         WHERE x.revision_id IS NOT p.current_revision_id AND p.slug > ? AND ${REACHABLE} ORDER BY p.slug LIMIT ?`,
      )
      .bind(after, limit)
      .all<UnreadPage>();
    return results;
  }

  /**
   * Stores the links of pages, in one transaction. A page that got another version in the meantime
   * changes nothing, so a slow job never overwrites a newer one. An address that no page uses any
   * more stays until `removeUnused`.
   */
  async storeLinks(
    pages: readonly (Pick<UnreadPage, 'slug' | 'revisionId'> & {
      links: readonly { address: string; host: string }[];
    })[],
  ): Promise<void> {
    const isCurrent = '(SELECT current_revision_id FROM pages WHERE slug = ?1) = ?2';
    const named = `SELECT l.id FROM external_links l
      WHERE l.address IN (SELECT value ->> 'address' FROM json_each(?3))`;
    if (!pages.length) return;
    await this.db.batch(
      pages.flatMap(({ slug, revisionId, links }) => [
        ...[
          `INSERT INTO external_links (address, host)
           SELECT value ->> 'address', value ->> 'host' FROM json_each(?3) WHERE ${isCurrent}
           ON CONFLICT DO NOTHING`,
          `DELETE FROM external_link_uses
           WHERE page_slug = ?1 AND link_id NOT IN (${named}) AND ${isCurrent}`,
          `INSERT INTO external_link_uses (link_id, page_slug)
           SELECT l.id, ?1 FROM (${named}) l WHERE ${isCurrent} ON CONFLICT DO NOTHING`,
        ].map((sql) => this.db.prepare(sql).bind(slug, revisionId, JSON.stringify(links))),
        this.db
          .prepare(
            `INSERT INTO external_link_reads (page_slug, revision_id) SELECT ?1, ?2 WHERE ${isCurrent}
             ON CONFLICT (page_slug) DO UPDATE SET revision_id = excluded.revision_id`,
          )
          .bind(slug, revisionId),
      ]),
    );
  }

  /**
   * Removes the links that no page uses any more. They start from nothing if they come back. Call it
   * only after all changed pages are read, because a link can move from one page to another. Pages
   * that readers can't open don't count, and neither do pages that the database no longer has.
   */
  async removeUnused(): Promise<void> {
    await this.db.batch(
      [
        `DELETE FROM external_link_reads
         WHERE page_slug NOT IN (SELECT p.slug FROM pages p WHERE ${REACHABLE})`,
        `DELETE FROM external_link_uses
         WHERE page_slug NOT IN (SELECT page_slug FROM external_link_reads)`,
        'DELETE FROM external_links WHERE id NOT IN (SELECT link_id FROM external_link_uses)',
      ].map((sql) => this.db.prepare(sql)),
    );
  }

  /**
   * Takes the links that are due, the longest untried ones first, and only one of each host. Another
   * job doesn't get them, or others of these hosts, for `HOLD_MS`. If this job stops, they are due
   * again after that.
   */
  async take(limit: number, now: number): Promise<TakenLink[]> {
    const { results } = await this.db
      .prepare(
        `UPDATE external_links SET tried_at = ?1, next_check_at = ?1 + ?2 WHERE id IN (
           SELECT id FROM (
             SELECT id, tried_at, ROW_NUMBER() OVER (PARTITION BY host ORDER BY tried_at, id) AS place
             FROM external_links l WHERE next_check_at <= ?1 AND NOT EXISTS (
               SELECT 1 FROM external_links o WHERE o.host = l.host AND o.tried_at > ?1 - ?2)
           ) WHERE place = 1 ORDER BY tried_at, id LIMIT ?3)
         RETURNING id, address, failures, problem, failing_since`,
      )
      .bind(now, HOLD_MS, limit)
      .all<LinkRow>();
    return results.map(({ failing_since, ...row }) => ({
      ...row,
      failingSince: failing_since,
      takenAt: now,
    }));
  }

  /** Gives back links that a job took and never opened, so the next job takes them first. */
  async release(taken: readonly TakenLink[]): Promise<void> {
    if (!taken.length) return;
    const ids = JSON.stringify(taken.map(({ id }) => id));
    const { takenAt } = taken[0] as TakenLink;
    await this.db
      .prepare(
        `UPDATE external_links SET tried_at = 0, next_check_at = ?1
         WHERE id IN (SELECT value FROM json_each(?2)) AND tried_at = ?1`,
      )
      .bind(takenAt, ids)
      .run();
  }

  /**
   * Stores what a check found. It changes nothing if another job took the link since, or if someone
   * said that it works.
   */
  async store(
    link: Pick<TakenLink, 'id' | 'takenAt'>,
    after: LinkHealth & { nextCheckAt: number },
    now: number,
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE external_links SET failures = ?, problem = ?, failing_since = ?, checked_at = ?,
           next_check_at = ? WHERE id = ? AND tried_at = ?`,
      )
      .bind(
        after.failures,
        after.problem,
        after.failingSince,
        now,
        after.nextCheckAt,
        link.id,
        link.takenAt,
      )
      .run();
  }

  /** The broken links, the ones that have failed for the longest time first. */
  async listBroken(limit: number): Promise<BrokenLink[]> {
    const { results } = await this.db
      .prepare(
        `SELECT id, address, problem, failing_since, checked_at, page_count,
           json_group_array(json_object('slug', slug, 'title', title) ORDER BY place) AS pages
         FROM (
           SELECT l.id, l.address, l.problem, l.failing_since, l.checked_at, p.slug, p.title,
             COUNT(*) OVER (PARTITION BY l.id) AS page_count,
             ROW_NUMBER() OVER (PARTITION BY l.id ORDER BY p.title COLLATE NOCASE, p.slug) AS place
           ${BROKEN})
         WHERE place <= ${PAGES_IN_LIST}
         GROUP BY id ORDER BY failing_since, address LIMIT ?`,
      )
      .bind(limit)
      .all<{
        id: string;
        address: string;
        problem: LinkProblem;
        failing_since: number;
        checked_at: number;
        page_count: number;
        pages: string;
      }>();
    return results.map((row) => ({
      id: row.id,
      address: row.address,
      problem: row.problem,
      failingSince: new Date(row.failing_since).toISOString(),
      checkedAt: new Date(row.checked_at).toISOString(),
      pages: JSON.parse(row.pages) as { slug: string; title: string }[],
      pageCount: row.page_count,
    }));
  }

  async countBroken(): Promise<number> {
    const count = await this.db
      .prepare(`SELECT COUNT(DISTINCT l.id) AS n ${BROKEN}`)
      .first<number>('n');
    return count ?? 0;
  }

  /**
   * Someone opened a broken link and it works: takes it off the list and writes the audit row, in one
   * transaction. It comes back only after it fails as often again, and the next check is months away.
   * The log names the link by its id, and the pages that use it.
   */
  async dismiss(
    id: string,
    by: { actorId: string; region: string | null; now: Date; newId: () => string },
  ): Promise<DismissalOutcome> {
    const isBroken = `id = ? AND failures >= ${FAILURES_UNTIL_BROKEN}`;
    try {
      const [logged] = await this.db.batch([
        // The actor is NULL if the sender may not review any more. The table refuses that, so the
        // whole batch fails. The roles are those of `canReview` in core.
        this.db
          .prepare(
            `INSERT INTO audit_log (id, action, ip_region, created_at, actor_id, target, detail)
             SELECT ?, ?, ?, ?,
               (SELECT id FROM users WHERE id = ? AND status = 'active'
                AND trust_level IN ('trusted', 'moderator', 'admin')),
               external_links.id,
               json_object('pages', (SELECT json_group_array(page_slug) FROM (
                 SELECT page_slug FROM external_link_uses WHERE link_id = external_links.id
                 ORDER BY page_slug LIMIT ${PAGES_IN_LOG})))
             FROM external_links WHERE ${isBroken}`,
          )
          .bind(by.newId(), DISMISSAL_ACTION, by.region, by.now.toISOString(), by.actorId, id),
        // Another time for `tried_at`, so that a check that runs right now doesn't count.
        this.db
          .prepare(
            `UPDATE external_links SET failures = 0, problem = NULL, failing_since = NULL,
               tried_at = MAX(?, tried_at + 1), next_check_at = ? WHERE ${isBroken}`,
          )
          .bind(by.now.getTime(), by.now.getTime() + CHECK_AFTER_DISMISSAL, id),
      ]);
      return logged?.meta.changes ? 'done' : 'not-listed';
    } catch (error) {
      if (String(error).includes('audit_log.actor_id')) return 'not-reviewer';
      throw error;
    }
  }
}
