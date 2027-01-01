import type {
  QueuedTarget,
  RevisionSummary,
  TrustLevel,
  VersionChange,
  VersionStep,
} from '@local-gazetteer/core';
import {
  TRUST_LEVELS,
  canHideVersions,
  canReadHiddenVersions,
  canShowVersions,
  linesToFind,
  versionsWithText,
} from '@local-gazetteer/core';
import { sha256Hex } from './accounts.js';
import {
  COMBINED_AS,
  NEWEST_WAITS,
  REPLACED_BY_NEWEST,
  REVISION_SUMMARY_SELECT,
  toRevisionSummary,
} from './d1-repository.js';
import type { RevisionSummaryRow } from './d1-repository.js';
import { D1RenderQueue, siteVersionStatement, versionIn } from './render-queue.js';

const HIDE = 'revision.hide';
const SHOW = 'revision.show';
const READ = 'revision.read';
const STEPS: Record<string, VersionStep> = { [HIDE]: 'hide', [SHOW]: 'show', [READ]: 'read' };

/**
 * Everything about the page `?1` that a moderator's choice depends on: its versions, what became of
 * each one, which one is current, and the last time that someone hid or showed one. Without that time,
 * a version that was hidden and shown again would look as if nothing had happened. As text, so that a
 * transaction can compare it.
 */
const STATE = `(SELECT json_object(
  'current', (SELECT current_revision_id FROM pages WHERE slug = ?1),
  'versions', (SELECT json_group_array(json_array(id, status, hidden) ORDER BY rowid)
    FROM revisions WHERE page_slug = ?1),
  'lastChange', (SELECT MAX(l.rowid) FROM revisions r JOIN audit_log l ON l.target = r.id
    WHERE r.page_slug = ?1 AND l.action IN ('${HIDE}', '${SHOW}'))))`;

/**
 * Most lines that are searched for inside the lines of other versions. That takes time for each line
 * and each version, so for more lines, only whole lines count. A copy of so many lines has some
 * of them unchanged.
 */
const MAX_LINES_INSIDE = 20;

/** Spaces around a line don't count, as in `linesToFind`. */
const TRIMMED = (line: string) => `trim(${line}, char(9, 11, 12, 13, 32, 160))`;

/**
 * The source and the summary of `r`, and the lines of both as a table. JSON writes the end of a line as
 * `\n`. A backslash of the text would confuse that, so it becomes a slash, here and in the lines to
 * find (`comparable`).
 */
const WORDS_OF_R = `replace(r.source || char(10) || r.summary, char(92), '/')`;
const LINES_OF_R = `json_each('[' ||
  replace(json_quote(${WORDS_OF_R}), char(92) || 'n', '","') || ']')`;
const comparable = (line: string) => line.replaceAll('\\', '/');

/** The row of the audit log for the last time that someone hid or showed the version `?1`. */
const LAST_CHANGE = `(SELECT l.id FROM audit_log l
  WHERE l.target = ?1 AND l.action IN ('${HIDE}', '${SHOW}') ORDER BY l.rowid DESC LIMIT 1)`;

/** A person, if their account is active and has one of the roles. Otherwise NULL. */
const ACTOR = (id: string, roles: string) => `(SELECT u.id FROM users u WHERE u.id = ${id}
  AND u.status = 'active' AND u.trust_level IN (SELECT value FROM json_each(${roles})))`;

const rolesThat = (may: (trustLevel: TrustLevel) => boolean) =>
  JSON.stringify(TRUST_LEVELS.filter(may));

/** All versions of a page at one moment. */
export interface PageVersions {
  slug: string;
  currentRevisionId: string | null;
  /** In the order in which they were sent. */
  versions: RevisionSummary[];
  /** The state that `hide` compares. */
  state: string;
  /** The same as a short text, for a form. */
  token: string;
}

/** A version that the form offers, hidden or not. */
export interface VersionInRange extends RevisionSummary {
  /**
   * Set if only the text led to this version: the line that it has too, or null if it's a copy of another
   * one. The line can come from a hidden version, so nobody sees it then.
   */
  found?: string | null;
}

/** The text of a hidden version. */
export interface HiddenText {
  source: string;
  summary: string;
}

export interface VersionActor {
  actorId: string;
  reason: string;
  region: string | null;
  now: Date;
}

/** What hiding or showing did. Only `changed` wrote anything. */
export type HidingOutcome =
  /** `version` is the site version that the change left. */
  | { status: 'changed'; version: number }
  /** The page or the version isn't as the moderator saw it. */
  | { status: 'conflict' }
  /** The role of the person doesn't allow it anymore. */
  | { status: 'refused' };

/** What came of asking for a hidden text. Nobody gets it without a row in the audit log. */
export type ReadingOutcome =
  | { status: 'read'; text: HiddenText }
  /** The version isn't hidden. */
  | { status: 'conflict' }
  | { status: 'refused' };

/** Hides the text of versions, and shows it again (decision 0031). */
export class D1HiddenVersions {
  constructor(private readonly db: D1Database) {}

  async versionsOf(slug: string): Promise<PageVersions> {
    // A batch is one transaction, so the rows and the state belong together.
    const [rows, states] = await this.db.batch([
      this.db
        .prepare(`${REVISION_SUMMARY_SELECT} WHERE r.page_slug = ?1 ORDER BY r.rowid`)
        .bind(slug),
      this.db.prepare(`SELECT ${STATE} AS state`).bind(slug),
    ]);
    const [row] = (states?.results ?? []) as { state: string }[];
    const state = row?.state ?? '';
    return {
      slug,
      currentRevisionId: (JSON.parse(state) as { current: string | null }).current,
      versions: ((rows?.results ?? []) as RevisionSummaryRow[]).map(toRevisionSummary),
      state,
      token: await sha256Hex(state),
    };
  }

  /**
   * The versions that can have the same text as the version `id`, in the order in which they were sent:
   * those of `versionsWithText`, copies of one of them that never went live, and every version that has
   * a line that `id` brought. Nothing if `id` is the current version.
   *
   * It compares hidden versions too, but their text never leaves this method, except for a line in
   * `found` that a visible version has as well.
   */
  async withText(
    { slug, versions, currentRevisionId }: PageVersions,
    id: string,
  ): Promise<VersionInRange[]> {
    const start = versions.find((v) => v.id === id);
    const range = versionsWithText(versions, id);
    if (!start || !range.length) return [];
    const ids = [id, start.parentRevisionId, currentRevisionId];
    const { results: texts } = await this.db
      .prepare('SELECT id, source FROM revisions WHERE id IN (?, ?, ?)')
      .bind(...ids)
      .all<{ id: string; source: string }>();
    const [version = '', before = '', current = ''] = ids.map(
      (one) => texts.find((t) => t.id === one)?.source,
    );
    const lines = linesToFind(slug, { version, before, current });
    const wanted = lines.map(comparable);
    const line =
      lines.length > MAX_LINES_INSIDE
        ? `(SELECT ${TRIMMED('value')} FROM ${LINES_OF_R}
            WHERE ${TRIMMED('value')} IN (SELECT value FROM json_each(?3)) LIMIT 1)`
        : `(SELECT value FROM json_each(?3) WHERE instr(${WORDS_OF_R}, value) LIMIT 1)`;
    const { results } = await this.db
      .prepare(
        `SELECT id, line FROM (
           SELECT r.id, ${line} AS line,
             r.status IN ('pending', 'rejected') AND r.source IN (
               SELECT source FROM revisions WHERE id IN (SELECT value FROM json_each(?2))) AS copy
           FROM revisions r
           WHERE r.page_slug = ?1 AND r.hidden = 0 AND r.id IS NOT ?4
             AND r.id NOT IN (SELECT value FROM json_each(?2)))
         WHERE line IS NOT NULL OR copy`,
      )
      .bind(slug, JSON.stringify(range.map((v) => v.id)), JSON.stringify(wanted), currentRevisionId)
      .all<{ id: string; line: string | null }>();
    const found = new Map(
      results.map((row) => [row.id, lines[wanted.indexOf(row.line ?? '')] ?? null]),
    );
    const inRange = new Set(range);
    return versions.flatMap((v): VersionInRange[] => {
      if (inRange.has(v)) return [v];
      const line = found.get(v.id);
      return line === undefined ? [] : [{ ...v, found: line }];
    });
  }

  /** Reads the text of a hidden version, and writes down who did, in one transaction. */
  async read(id: string, by: Omit<VersionActor, 'reason'>): Promise<ReadingOutcome> {
    const outcome = await this.attempt([
      this.db
        .prepare(
          `INSERT INTO audit_log (id, action, ip_region, created_at, actor_id, target)
           SELECT lower(hex(randomblob(16))), '${READ}', ?2, ?3, ${ACTOR('?4', '?5')},
             (SELECT id FROM revisions WHERE id = ?1 AND hidden = 1)`,
        )
        .bind(id, by.region, by.now.toISOString(), by.actorId, rolesThat(canReadHiddenVersions)),
      this.db.prepare('SELECT source, summary FROM revisions WHERE id = ? AND hidden = 1').bind(id),
    ]);
    if (!Array.isArray(outcome)) return outcome;
    const [text] = (outcome[1]?.results ?? []) as HiddenText[];
    return text ? { status: 'read', text } : { status: 'conflict' };
  }

  /**
   * Who hid a version, showed it again or read its hidden text, newest first. `last` is the id of the
   * last change, and a reading is none.
   */
  async changesOf(id: string): Promise<{ changes: VersionChange[]; last: string | null }> {
    const { results } = await this.db
      .prepare(
        `SELECT l.id, l.action, l.created_at, l.detail ->> 'reason' AS reason, u.display_name
         FROM audit_log l JOIN users u ON u.id = l.actor_id
         WHERE l.target = ? AND l.action IN ('${HIDE}', '${SHOW}', '${READ}') ORDER BY l.rowid DESC`,
      )
      .bind(id)
      .all<{
        id: string;
        action: string;
        created_at: string;
        reason: string | null;
        display_name: string;
      }>();
    return {
      last: results.find((row) => row.action !== READ)?.id ?? null,
      changes: results.map((row) => ({
        step: STEPS[row.action] ?? 'hide',
        actorName: row.display_name,
        at: row.created_at,
        reason: row.reason ?? '',
      })),
    };
  }

  /**
   * Hides the versions `ids` of a page, all or none of them. They have to be versions of this page that
   * aren't hidden, and at least one. An edit that waits is rejected, with the
   * versions that it replaced, because those would come back to the queue. One that went live together with
   * newer changes doesn't wait, so nobody rejects it. `renders` are the
   * stored pages that show a summary of one of them.
   */
  async hide(
    page: Pick<PageVersions, 'slug' | 'state'>,
    ids: readonly string[],
    by: VersionActor,
    renders: { targets: readonly QueuedTarget[]; heldUntil: number },
  ): Promise<HidingOutcome> {
    if (!ids.length) return { status: 'conflict' };
    const chosen = JSON.stringify([...new Set(ids)]);
    const at = by.now.toISOString();
    const rejected = `SELECT r.id FROM revisions r
        WHERE r.status = 'pending' AND ${COMBINED_AS} IS NULL
          AND r.id IN (SELECT value FROM json_each(?1))
      UNION SELECT r.id FROM revisions newest JOIN revisions r ON ${REPLACED_BY_NEWEST}
        WHERE ${NEWEST_WAITS} AND newest.id IN (SELECT value FROM json_each(?1))`;
    return this.run(
      [
        // The actor is NULL if the role is gone, and the target if the page changed or has no such visible
        // version. The table refuses both, so the whole batch fails.
        this.db
          .prepare(
            `INSERT INTO audit_log (id, action, ip_region, created_at, detail, actor_id, target)
             SELECT lower(hex(randomblob(16))), '${HIDE}', ?3, ?4, json_object('reason', ?5),
               ${ACTOR('?6', '?7')}, IIF(${STATE} = ?8, (SELECT r.id FROM revisions r
                 WHERE r.id = value AND r.page_slug = ?1 AND r.hidden = 0), NULL)
             FROM json_each(?2)`,
          )
          .bind(
            page.slug,
            chosen,
            by.region,
            at,
            by.reason,
            by.actorId,
            rolesThat(canHideVersions),
            page.state,
          ),
        this.db
          .prepare(
            `INSERT INTO audit_log (id, action, target, ip_region, created_at, actor_id)
             SELECT lower(hex(randomblob(16))), 'revision.reject', id, ?2, ?3, ?4
             FROM (${rejected})`,
          )
          .bind(chosen, by.region, at, by.actorId),
        this.db
          .prepare(`UPDATE revisions SET status = 'rejected' WHERE id IN (${rejected})`)
          .bind(chosen),
        this.db
          .prepare(
            'UPDATE revisions SET hidden = 1 WHERE id IN (SELECT value FROM json_each(?)) AND hidden = 0',
          )
          .bind(chosen),
      ],
      renders,
    );
  }

  /** Shows one version again. `last` is its last change, as the admin saw it. */
  async show(
    id: string,
    last: string,
    by: VersionActor,
    renders: { targets: readonly QueuedTarget[]; heldUntil: number },
  ): Promise<HidingOutcome> {
    return this.run(
      [
        this.db
          .prepare(
            `INSERT INTO audit_log (id, action, ip_region, created_at, detail, actor_id, target)
             SELECT lower(hex(randomblob(16))), '${SHOW}', ?2, ?3, json_object('reason', ?4),
               ${ACTOR('?5', '?6')},
               (SELECT id FROM revisions WHERE id = ?1 AND hidden = 1 AND ${LAST_CHANGE} = ?7)`,
          )
          .bind(
            id,
            by.region,
            by.now.toISOString(),
            by.reason,
            by.actorId,
            rolesThat(canShowVersions),
            last,
          ),
        this.db.prepare('UPDATE revisions SET hidden = 0 WHERE id = ?').bind(id),
      ],
      renders,
    );
  }

  private async run(
    statements: readonly D1PreparedStatement[],
    { targets, heldUntil }: { targets: readonly QueuedTarget[]; heldUntil: number },
  ): Promise<HidingOutcome> {
    const outcome = await this.attempt([
      ...statements,
      // After the change, which raises the site version.
      new D1RenderQueue(this.db).addStatement(targets, heldUntil),
      siteVersionStatement(this.db),
    ]);
    return Array.isArray(outcome)
      ? { status: 'changed', version: versionIn(outcome.at(-1)) }
      : outcome;
  }

  /** Runs a transaction that starts with a row of the audit log, and tells why the table refused it. */
  private async attempt(
    statements: D1PreparedStatement[],
  ): Promise<D1Result[] | { status: 'conflict' | 'refused' }> {
    try {
      return await this.db.batch(statements);
    } catch (error) {
      const message = String(error);
      if (message.includes('audit_log.actor_id')) return { status: 'refused' };
      if (message.includes('audit_log.target')) return { status: 'conflict' };
      throw error;
    }
  }
}
