import type { PageProtection, ProtectedPage, ProtectionChange } from '@local-gazetteer/core';

/** The action in the audit log for the start and the end of a protection. */
const PROTECTION_ACTION = 'page.protection';

/** What a moderator's change of the protection did. Only `changed` wrote anything. */
export type ProtectionOutcome =
  | 'changed'
  /** The protection is not the one that the form started from. */
  | 'conflict'
  /** The person who sent the form is neither a moderator nor an admin any more. */
  | 'not-moderator';

/**
 * The row of the audit log for the last change of the page `p`. By `rowid` and not by time,
 * because the clocks of two Workers can disagree. Its id is the version of the protection.
 */
const LAST_CHANGE = `(SELECT MAX(l.rowid) FROM audit_log l
  WHERE l.action = '${PROTECTION_ACTION}' AND l.target = p.slug)`;
const VERSION = `COALESCE((SELECT v.id FROM audit_log v WHERE v.rowid = ${LAST_CHANGE}), '')`;

/** The protected pages as moderators see and change them (decision 0023). */
export class D1PageProtection {
  constructor(private readonly db: D1Database) {}

  /** The protection of one page, or null if the page does not exist. */
  async find(slug: string): Promise<PageProtection | null> {
    const row = await this.db
      .prepare(
        `SELECT p.slug, p.title, ${VERSION} AS version,
           EXISTS (SELECT 1 FROM protected_pages WHERE slug = p.slug) AS needs_approval
         FROM pages p WHERE p.slug = ?`,
      )
      .bind(slug)
      .first<{ slug: string; title: string; version: string; needs_approval: number }>();
    return (
      row && {
        slug: row.slug,
        title: row.title,
        version: row.version,
        needsApproval: row.needs_approval === 1,
      }
    );
  }

  /** Every protected page, by title. */
  async list(): Promise<ProtectedPage[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.slug, p.title, c.detail, c.created_at, u.display_name
         FROM protected_pages x JOIN pages p ON p.slug = x.slug
         LEFT JOIN audit_log c ON c.rowid = ${LAST_CHANGE}
         LEFT JOIN users u ON u.id = c.actor_id
         ORDER BY p.title COLLATE NOCASE, p.slug`,
      )
      .all<{ slug: string; title: string } & (ChangeRow | Record<keyof ChangeRow, null>)>();
    return results.map((row) => ({
      slug: row.slug,
      title: row.title,
      change: row.detail === null ? null : toChange(row),
    }));
  }

  /** The latest changes of the protection of a page, newest first. */
  async listChanges(slug: string, limit: number): Promise<ProtectionChange[]> {
    const { results } = await this.db
      .prepare(
        `SELECT l.detail, l.created_at, u.display_name
         FROM audit_log l JOIN users u ON u.id = l.actor_id
         WHERE l.action = ? AND l.target = ? ORDER BY l.rowid DESC LIMIT ?`,
      )
      .bind(PROTECTION_ACTION, slug, limit)
      .all<ChangeRow>();
    return results.map(toChange);
  }

  /**
   * Starts or stops protecting a page and writes the audit row, in one transaction. `page` is
   * the page as the moderator saw it, and `needsApproval` is the opposite of what it had.
   */
  async change(
    page: Pick<PageProtection, 'slug' | 'version'>,
    needsApproval: boolean,
    by: { actorId: string; reason: string; region: string | null; now: Date; newId: () => string },
  ): Promise<ProtectionOutcome> {
    const detail = { needsApproval: [!needsApproval, needsApproval], reason: by.reason };
    try {
      await this.db.batch([
        // The actor is NULL if the sender is no moderator any more, and the target is NULL if the
        // protection changed. The table refuses both, so the whole batch fails. The version misses
        // a change by SQL, which writes no audit row, so the state must be the old one too.
        this.db
          .prepare(
            `INSERT INTO audit_log (id, action, ip_region, created_at, detail, actor_id, target)
             VALUES (?, ?, ?, ?, ?,
               (SELECT id FROM users
                WHERE id = ? AND trust_level IN ('moderator', 'admin') AND status = 'active'),
               (SELECT p.slug FROM pages p WHERE p.slug = ? AND ${VERSION} = ?
                 AND EXISTS (SELECT 1 FROM protected_pages WHERE slug = p.slug) = ?))`,
          )
          .bind(
            by.newId(),
            PROTECTION_ACTION,
            by.region,
            by.now.toISOString(),
            JSON.stringify(detail),
            by.actorId,
            page.slug,
            page.version,
            needsApproval ? 0 : 1,
          ),
        this.db
          .prepare(
            needsApproval
              ? 'INSERT INTO protected_pages (slug) VALUES (?)'
              : 'DELETE FROM protected_pages WHERE slug = ?',
          )
          .bind(page.slug),
      ]);
      return 'changed';
    } catch (error) {
      const message = String(error);
      if (message.includes('audit_log.actor_id')) return 'not-moderator';
      if (message.includes('audit_log.target')) return 'conflict';
      throw error;
    }
  }
}

interface ChangeRow {
  detail: string;
  created_at: string;
  display_name: string;
}

function toChange(row: ChangeRow): ProtectionChange {
  const detail = JSON.parse(row.detail) as { needsApproval: [boolean, boolean]; reason: string };
  return {
    actorName: row.display_name,
    at: row.created_at,
    needsApproval: detail.needsApproval[1],
    reason: detail.reason,
  };
}
