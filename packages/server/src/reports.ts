import type {
  Report,
  ReportAction,
  ReportDecision,
  ReportGroup,
  ReportKind,
  ReportReason,
  ReportSubject,
  ReportTarget,
  TrustLevel,
} from '@local-gazetteer/core';
import {
  CLOSED_REPORT_DAYS,
  REPORT_ACTIONS,
  TRUST_LEVELS,
  canReadEdit,
  canReadReports,
} from '@local-gazetteer/core';
import { D1PageRepository } from './d1-repository.js';
import { D1PhotoRepository } from './photo-repository.js';
import { D1QuestionRepository } from './question-repository.js';

const LOGGED_AS: Record<ReportAction, string> = {
  fixed: 'report.fixed',
  dismissed: 'report.dismissed',
  reopen: 'report.reopened',
};

/** Most reports that the queue shows at once. The others come once these are closed. */
const MOST_IN_QUEUE = 200;

/** The title and the page of what the columns `kind` and `target` of `r` name. */
const SUBJECT = `r.kind, r.target,
    CASE r.kind WHEN 'photo' THEN NULLIF(ph.description, '') WHEN 'question' THEN q.text
      ELSE p.title END AS title,
    CASE r.kind WHEN 'page' THEN r.target WHEN 'version' THEN v.page_slug
      WHEN 'question' THEN q.page_slug END AS page_slug,
    v.created_at AS version_at`;
const SUBJECT_JOINS = `LEFT JOIN photos ph ON r.kind = 'photo' AND ph.id = r.target
  LEFT JOIN questions q ON r.kind = 'question' AND q.id = r.target
  LEFT JOIN revisions v ON r.kind = 'version' AND v.id = r.target
  LEFT JOIN pages p ON p.slug = IIF(r.kind = 'page', r.target, v.page_slug)`;

interface SubjectRow {
  kind: ReportKind;
  target: string;
  title: string | null;
  page_slug: string | null;
  version_at: string | null;
}

const toSubject = (row: SubjectRow): ReportSubject => ({
  kind: row.kind,
  target: row.target,
  title: row.title,
  pageSlug: row.page_slug,
  versionAt: row.version_at,
});

interface ReportRow {
  id: string;
  reason: ReportReason;
  text: string;
  created_at: string;
  reporter_id: string | null;
  display_name: string | null;
}

const toReport = (row: ReportRow): Report => ({
  id: row.id,
  reason: row.reason,
  text: row.text,
  reporter: row.reporter_id ? { id: row.reporter_id, name: row.display_name ?? '' } : null,
  createdAt: row.created_at,
});

/** What became of a decision. Only `done` wrote anything. */
export type DecisionOutcome =
  | 'done'
  /** Someone else closed or reopened it, or it's deleted. */
  | 'conflict'
  /** The role of the person doesn't allow it anymore. */
  | 'refused';

/** Reports from readers (decision 0041). */
export class D1Reports {
  constructor(private readonly db: D1Database) {}

  /** What a report would be about, or null if the visitor can't see such a thing on the site. */
  async subjectFor(
    { kind, target }: ReportTarget,
    visitor: { id: string; trustLevel: TrustLevel } | null,
  ): Promise<ReportSubject | null> {
    const subject = { kind, target, title: null, pageSlug: null, versionAt: null };
    switch (kind) {
      case 'page': {
        const page = await new D1QuestionRepository(this.db).pageToAskAbout(target);
        return page && { ...subject, title: page.title, pageSlug: page.slug };
      }
      case 'photo': {
        const photo = await new D1PhotoRepository(this.db).find(target);
        return photo?.status === 'published' ? { ...subject, title: photo.description } : null;
      }
      case 'question': {
        const question = await new D1QuestionRepository(this.db).findPublic(target);
        return (
          question && {
            ...subject,
            title: question.text,
            pageSlug: question.pageSlug,
            hasAnswers: question.answerCount > 0,
          }
        );
      }
      case 'version': {
        const pages = new D1PageRepository(this.db);
        const version = await pages.getRevisionSummary(target);
        if (!version || !canReadEdit(version, visitor)) return null;
        const title = (await pages.getPage(version.slug))?.title ?? null;
        return { ...subject, title, pageSlug: version.slug, versionAt: version.createdAt };
      }
    }
  }

  /**
   * Stores a report. If an open one says the same about the same thing, for example after a form that
   * was sent twice, nothing changes.
   */
  async add(
    report: ReportTarget & { reason: ReportReason; text: string; reporterId: string | null },
    { id, now }: { id: string; now: Date },
  ): Promise<'stored' | 'known' | 'refused'> {
    const mayReport = `(?1 IS NULL OR EXISTS (SELECT 1 FROM users WHERE id = ?1 AND status = 'active'))`;
    const [may, inserted] = await this.db.batch<{ may: number }>([
      this.db.prepare(`SELECT ${mayReport} AS may`).bind(report.reporterId),
      this.db
        .prepare(
          `INSERT INTO reports (reporter_id, id, kind, target, reason, text, created_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE ${mayReport} AND NOT EXISTS (SELECT 1 FROM reports
             WHERE kind = ?3 AND target = ?4 AND reason = ?5 AND text = ?6 AND closed_at IS NULL)`,
        )
        .bind(
          report.reporterId,
          id,
          report.kind,
          report.target,
          report.reason,
          report.text,
          now.toISOString(),
        ),
    ]);
    if (!may?.results[0]?.may) return 'refused';
    return inserted?.meta.changes ? 'stored' : 'known';
  }

  /** How many reports are open. */
  async count(): Promise<number> {
    const n = await this.db
      .prepare('SELECT COUNT(*) AS n FROM reports WHERE closed_at IS NULL')
      .first<number>('n');
    return n ?? 0;
  }

  /** The open reports, together for each thing. What waits longest comes first. */
  async open(limit = MOST_IN_QUEUE): Promise<ReportGroup[]> {
    const { results } = await this.db
      .prepare(
        `SELECT r.id, r.reason, r.text, r.created_at, r.reporter_id, u.display_name, ${SUBJECT}
         FROM (SELECT *, rowid AS place, MIN(rowid) OVER (PARTITION BY kind, target) AS first
           FROM reports WHERE closed_at IS NULL) r
         LEFT JOIN users u ON u.id = r.reporter_id ${SUBJECT_JOINS}
         ORDER BY r.first, r.place LIMIT ?`,
      )
      .bind(limit)
      .all<SubjectRow & ReportRow>();
    const groups = new Map<string, ReportGroup>();
    for (const row of results) {
      const key = `${row.kind} ${row.target}`;
      const reports = [...(groups.get(key)?.reports ?? []), toReport(row)];
      groups.set(key, { ...toSubject(row), reports });
    }
    return [...groups.values()];
  }

  /**
   * Closes a report or opens it again. The audit log keeps what it was about, the reason that the reader
   * chose and the decision. Closing one also deletes those that were closed long ago, so no scheduled
   * job has to.
   */
  async decide(
    id: string,
    action: ReportAction,
    by: { actorId: string; region: string | null; now: Date },
  ): Promise<DecisionOutcome> {
    const now = by.now.toISOString();
    const closes = action !== 'reopen';
    const cutoff = new Date(by.now.getTime() - CLOSED_REPORT_DAYS * 24 * 60 * 60 * 1000);
    try {
      await this.db.batch([
        // The actor is NULL if the role is gone, and the target if the report is, or if someone else made
        // the same decision first. The table refuses both, so the whole batch fails.
        this.db
          .prepare(
            `INSERT INTO audit_log (id, action, ip_region, created_at, detail, actor_id, target)
             SELECT lower(hex(randomblob(16))), ?2, ?3, ?4,
               json_object('kind', r.kind, 'reason', r.reason, 'report', r.id),
               (SELECT u.id FROM users u WHERE u.id = ?5 AND u.status = 'active'
                 AND u.trust_level IN (SELECT value FROM json_each(?6))),
               r.target
             FROM (SELECT ?1 AS id) chosen LEFT JOIN reports r
               ON r.id = chosen.id AND r.closed_at IS ${closes ? 'NULL' : 'NOT NULL'}`,
          )
          .bind(
            id,
            LOGGED_AS[action],
            by.region,
            now,
            by.actorId,
            JSON.stringify(TRUST_LEVELS.filter(canReadReports)),
          ),
        this.db
          .prepare('UPDATE reports SET closed_at = ? WHERE id = ?')
          .bind(closes ? now : null, id),
        ...(closes
          ? [this.db.prepare('DELETE FROM reports WHERE closed_at <= ?').bind(cutoff.toISOString())]
          : []),
      ]);
      return 'done';
    } catch (error) {
      const message = String(error);
      if (message.includes('audit_log.actor_id')) return 'refused';
      if (message.includes('audit_log.target')) return 'conflict';
      throw error;
    }
  }

  /** The decisions, newest first, each with the report that it closed. */
  async decisions({ limit, offset }: { limit: number; offset: number }): Promise<ReportDecision[]> {
    const { results } = await this.db
      .prepare(
        `SELECT r.action, r.at, r.reason, actor.display_name AS actor_name, ${SUBJECT},
           c.id, c.text, c.created_at, c.reporter_id, u.display_name
         FROM (SELECT rowid AS place, action, actor_id, created_at AS at, target,
             detail ->> 'kind' AS kind, detail ->> 'reason' AS reason, detail ->> 'report' AS report
           FROM audit_log WHERE action IN (SELECT value FROM json_each(?1))) r
         JOIN users actor ON actor.id = r.actor_id
         LEFT JOIN reports c ON c.id = r.report AND c.closed_at = r.at
         LEFT JOIN users u ON u.id = c.reporter_id ${SUBJECT_JOINS}
         ORDER BY r.place DESC LIMIT ?2 OFFSET ?3`,
      )
      .bind(JSON.stringify(Object.values(LOGGED_AS)), limit, offset)
      .all<
        SubjectRow & { action: string; at: string; reason: ReportReason; actor_name: string } & (
            ReportRow | { id: null }
          )
      >();
    return results.map((row) => ({
      ...toSubject(row),
      reason: row.reason,
      action: REPORT_ACTIONS.find((action) => LOGGED_AS[action] === row.action) ?? 'fixed',
      actorName: row.actor_name,
      at: row.at,
      report: row.id === null ? null : toReport(row),
    }));
  }
}
