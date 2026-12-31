import type {
  AnsweredQuestion,
  AnsweringEdit,
  ContentPage,
  PageLink,
  Question,
  QuestionChange,
  QuestionDetails,
  QuestionOutcome,
  QuestionStatus,
  QuestionStep,
  QuestionType,
  QueuedTarget,
  TrustLevel,
} from '@local-gazetteer/core';
import {
  MAX_QUESTION_LENGTH,
  TRUST_LEVELS,
  answersNeeded,
  canDecideFrom,
  isValidStorageSlug,
  mayDecideQuestion,
  questionAfter,
} from '@local-gazetteer/core';
import { REACHABLE } from './d1-repository.js';
import type { D1RenderQueue } from './render-queue.js';
import { siteVersionStatement, versionIn } from './render-queue.js';

/** What the transaction of a new question needs. */
export interface NewQuestion {
  id: string;
  pageSlug: string;
  details: QuestionDetails;
  authorId: string;
  /** The level that decided about the status. */
  trustLevel: TrustLevel;
  status: 'waiting' | 'open';
  /** For an import: nobody may ever have asked the same on this page, whatever happened to it. */
  isImport?: boolean;
  now: Date;
}

export type AskOutcome =
  /** `version` is the site version that the question left. */
  | { status: 'stored'; version: number }
  /**
   * The same account asks the same on this page already, for example after a form sent twice. For an
   * import, anyone asked it before.
   */
  | { status: 'repeated'; id: string }
  /** The account is suspended, or, for a question to publish at once, has another role by now. */
  | { status: 'refused' }
  /** The page is gone, for example because the entry that it describes is no longer in use. */
  | { status: 'no-page' };

/** What a decision about a question did. Only `changed` wrote anything. */
export type QuestionDecision =
  | { status: 'changed'; version: number }
  /** The question is not in the state that the form started from. */
  | { status: 'conflict' }
  /** The account may not decide this anymore. */
  | { status: 'refused' };

/** The stored page that a change makes stale, for the request that makes the change. */
export interface QuestionRenders {
  targets: readonly QueuedTarget[];
  /** Left out if the request doesn't render the page itself. */
  heldUntil?: number;
}

/** Which open questions a list has. */
export interface QuestionFilter {
  type?: QuestionType;
  area?: string;
  /** The storage slug of a page. */
  pageSlug?: string;
  /** Only those with an answer that nobody has worked into the page yet. */
  needsEdit?: boolean;
}

interface Window {
  limit: number;
  offset?: number;
}

/** Open questions of one page that the editor and the page can show. A page never needs more. */
const MOST_ON_A_PAGE = 100;

/**
 * An import can name thousands of questions and pages. A query takes them as one JSON text, because
 * D1 allows 100 parameters, and in parts, because a text and an answer can only be so long.
 */
const QUESTIONS_AT_ONCE = 200;
const PAGES_AT_ONCE = 20;

function* inParts<T>(all: readonly T[], size: number): Generator<T[]> {
  for (let i = 0; i < all.length; i += size) yield all.slice(i, i + size);
}

/** The questions on pages, in D1 (decision 0027). */
export class D1QuestionRepository {
  constructor(private readonly db: D1Database) {}

  /** A question in any state. The caller checks who may see it. */
  async find(id: string): Promise<Question | null> {
    const row = await this.db.prepare(`${SELECT} WHERE q.id = ?`).bind(id).first<QuestionRow>();
    return row ? toQuestion(row) : null;
  }

  /** A question that everyone may see, on a page that readers can open. */
  async findPublic(id: string): Promise<Question | null> {
    const row = await this.db
      .prepare(`${SELECT} WHERE q.id = ? AND q.status IN ('open', 'closed') AND ${REACHABLE}`)
      .bind(id)
      .first<QuestionRow>();
    return row ? toQuestion(row) : null;
  }

  /** The open questions of a page, newest first, and how many there are. */
  async openOnPage(
    slug: string,
    limit = MOST_ON_A_PAGE,
  ): Promise<{ questions: Question[]; total: number }> {
    const { results } = await this.db
      .prepare(
        `${selectWith('COUNT(*) OVER () AS total')} WHERE q.page_slug = ? AND q.status = 'open'
         ORDER BY q.created_at DESC, q.id DESC LIMIT ?`,
      )
      .bind(slug, limit)
      .all<QuestionRow & { total: number }>();
    return { questions: results.map(toQuestion), total: results[0]?.total ?? 0 };
  }

  /** The open questions of the whole site, newest first. */
  async listOpen(filter: QuestionFilter, { limit, offset = 0 }: Window): Promise<Question[]> {
    // With `needsEdit`, the plus sign keeps SQLite from going through every open question.
    const where = [
      filter.needsEdit ? `+q.status = 'open' AND ${IS_ANSWERED}` : "q.status = 'open'",
      REACHABLE,
    ];
    const params: string[] = [];
    if (filter.type !== undefined) {
      where.push('q.type = ?');
      params.push(filter.type);
    }
    if (filter.area !== undefined) {
      // Pages keep the name of a retired area, and count under its replacement. The page that
      // describes the area belongs to it too.
      where.push(`(p.area = ? OR p.slug = 'areas/' || ? OR p.area IN
        (SELECT slug FROM vocabulary WHERE kind = 'area' AND replacement = ?))`);
      params.push(filter.area, filter.area, filter.area);
    }
    if (filter.pageSlug !== undefined) {
      where.push('q.page_slug = ?');
      params.push(filter.pageSlug);
    }
    return this.list(
      this.db
        .prepare(
          `${SELECT} WHERE ${where.join(' AND ')}
           ORDER BY q.created_at DESC, q.id DESC LIMIT ? OFFSET ?`,
        )
        .bind(...params, limit, offset),
    );
  }

  /** The questions that wait for review, the oldest first. */
  async waiting(limit: number): Promise<Question[]> {
    return this.list(
      this.db
        .prepare(`${SELECT} WHERE q.status = 'waiting' ORDER BY q.created_at, q.id LIMIT ?`)
        .bind(limit),
    );
  }

  async countWaiting(): Promise<number> {
    const count = await this.db
      .prepare("SELECT COUNT(*) AS n FROM questions WHERE status = 'waiting'")
      .first<number>('n');
    return count ?? 0;
  }

  /**
   * How many open questions have an answer that nobody has worked into the page yet. Every moderation
   * page asks this. It starts from the answers, because an import can bring thousands of open
   * questions, and the plus sign keeps SQLite from starting with those.
   */
  async countNeedingEdit(): Promise<number> {
    const count = await this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM questions q JOIN pages p ON p.slug = q.page_slug
         WHERE ${IS_ANSWERED} AND +q.status = 'open' AND ${REACHABLE}`,
      )
      .first<number>('n');
    return count ?? 0;
  }

  /** All questions, or those of one author, in any state and newest first. */
  async latest({ limit, offset = 0 }: Window, authorId?: string): Promise<Question[]> {
    return this.list(
      this.db
        .prepare(
          `${SELECT} ${authorId === undefined ? '' : 'WHERE q.author_id = ?3'}
           ORDER BY q.created_at DESC, q.id DESC LIMIT ?1 OFFSET ?2`,
        )
        .bind(limit, offset, ...(authorId === undefined ? [] : [authorId])),
    );
  }

  /**
   * The questions whose page search engines may index, for the sitemap: open ones first, at most
   * `limit`. `renderQuestion` has the same rule.
   */
  async indexable(limit: number): Promise<{ id: string; isOpen: boolean }[]> {
    const { results } = await this.db
      .prepare(
        `SELECT q.id, q.status FROM questions q JOIN pages p ON p.slug = q.page_slug
         WHERE (q.status = 'open' OR (q.status = 'closed' AND q.closed_as = 'answered'
             AND (${HAS_ANSWER} OR EXISTS (SELECT 1 FROM question_edits e WHERE e.question_id = q.id))))
           AND ${REACHABLE}
         ORDER BY q.status DESC, q.id LIMIT ?`,
      )
      .bind(limit)
      .all<{ id: string; status: string }>();
    return results.map(({ id, status }) => ({ id, isOpen: status === 'open' }));
  }

  /** The page that a question can be about: one that readers can open. */
  async pageToAskAbout(slug: string): Promise<PageLink | null> {
    return this.db
      .prepare(`SELECT p.slug, p.title FROM pages p WHERE p.slug = ? AND ${REACHABLE}`)
      .bind(slug)
      .first<PageLink>();
  }

  /** Those of these pages that a question can be about, with the text that they have now. */
  async pagesToAskAbout(slugs: readonly string[]): Promise<ContentPage[]> {
    const pages: ContentPage[] = [];
    for (const some of inParts(slugs, PAGES_AT_ONCE)) {
      const { results } = await this.db
        .prepare(
          `SELECT p.slug, r.source FROM pages p JOIN revisions r ON r.id = p.current_revision_id
           WHERE p.slug IN (SELECT value FROM json_each(?)) AND ${REACHABLE}`,
        )
        .bind(JSON.stringify(some))
        .all<ContentPage>();
      pages.push(...results);
    }
    return pages;
  }

  /**
   * Those of these questions that the site doesn't have, neither from this account nor from another
   * one, and in no state. A question keeps its page, its words and its row for good, so this also
   * finds one that was closed, hidden or withdrawn. One that can't be stored counts as never asked,
   * and is not sent to the database, because it can be too long for a query.
   */
  async neverAsked<T extends { page: string | null; text: string | null }>(
    questions: readonly T[],
  ): Promise<T[]> {
    const isPossible = ({ page, text }: T) =>
      page !== null &&
      isValidStorageSlug(page) &&
      text !== null &&
      text.length <= MAX_QUESTION_LENGTH;
    const known = new Set<T>();
    for (const some of inParts(questions.filter(isPossible), QUESTIONS_AT_ONCE)) {
      const { results } = await this.db
        .prepare(
          `SELECT l.key FROM json_each(?) l WHERE EXISTS (SELECT 1 FROM questions q
             WHERE q.page_slug = l.value ->> 0 AND q.text = l.value ->> 1)`,
        )
        .bind(JSON.stringify(some.map(({ page, text }) => [page, text])))
        .all<{ key: number }>();
      const keys = new Set(results.map(({ key }) => key));
      for (const question of some.filter((_, i) => keys.has(i))) known.add(question);
    }
    return questions.filter((question) => !known.has(question));
  }

  /**
   * Those of these ids that name an open question on this page. An edit that waits keeps only them.
   * If someone opens another one again later, the approval must not close it.
   */
  async openIdsOnPage(slug: string, ids: readonly string[]): Promise<string[]> {
    if (!ids.length) return [];
    const { results } = await this.db
      .prepare(
        `SELECT id FROM questions WHERE page_slug = ? AND status = 'open'
           AND id IN (SELECT value FROM json_each(?)) ORDER BY id`,
      )
      .bind(slug, JSON.stringify(ids))
      .all<{ id: string }>();
    return results.map((row) => row.id);
  }

  /** The questions that an edit closes when it goes live: those it ticks that are still open. */
  async openTickedBy(revisionId: string): Promise<Question[]> {
    return this.list(
      this.db
        .prepare(
          `${SELECT} JOIN revisions r ON r.id = ? AND r.page_slug = q.page_slug
           WHERE q.status = 'open' AND q.id IN (SELECT value FROM json_each(r.question_ids))
           ORDER BY q.created_at DESC, q.id DESC`,
        )
        .bind(revisionId),
    );
  }

  /** The edits that answered a question, the first one first. */
  async answeringEdits(id: string): Promise<AnsweringEdit[]> {
    const { results } = await this.db
      .prepare(
        `SELECT e.revision_id, u.display_name, e.created_at FROM question_edits e
         JOIN revisions r ON r.id = e.revision_id JOIN users u ON u.id = r.author_id
         WHERE e.question_id = ? ORDER BY e.created_at, e.revision_id`,
      )
      .bind(id)
      .all<{ revision_id: string; display_name: string; created_at: string }>();
    return results.map((row) => ({
      revisionId: row.revision_id,
      authorName: row.display_name,
      at: row.created_at,
    }));
  }

  /** What the edits of a page answered, by the id of the edit. */
  async answeredOnPage(slug: string): Promise<Map<string, AnsweredQuestion[]>> {
    return this.answered(
      this.db.prepare(`${ANSWERED} WHERE q.page_slug = ? ORDER BY q.created_at, q.id`).bind(slug),
    );
  }

  /** What one edit answered. */
  async answeredBy(revisionId: string): Promise<AnsweredQuestion[]> {
    const found = await this.answered(
      this.db
        .prepare(`${ANSWERED} WHERE e.revision_id = ? ORDER BY q.created_at, q.id`)
        .bind(revisionId),
    );
    return found.get(revisionId) ?? [];
  }

  /** The decisions about a question, newest first. */
  async changes(id: string): Promise<QuestionChange[]> {
    const { results } = await this.db
      .prepare(
        `SELECT l.action, l.detail, l.created_at, u.display_name
         FROM audit_log l JOIN users u ON u.id = l.actor_id
         WHERE l.target = ? AND l.action LIKE '${AUDIT_PREFIX}%' ORDER BY l.rowid DESC`,
      )
      .bind(id)
      .all<{ action: string; detail: string; created_at: string; display_name: string }>();
    return results.map((row) => ({
      step: row.action.slice(AUDIT_PREFIX.length) as QuestionStep,
      actorName: row.display_name,
      at: row.created_at,
      reason: (JSON.parse(row.detail) as { reason: string }).reason,
    }));
  }

  /**
   * Adds a question and queues its page if everyone sees the question at once. The database decides
   * in the end, because an admin can change the account, and an entry can retire, during the
   * request.
   */
  async insert(
    question: NewQuestion,
    queue: D1RenderQueue,
    renders: QuestionRenders,
  ): Promise<AskOutcome> {
    const { details } = question;
    const at = question.now.toISOString();
    const isOpen = question.status === 'open';
    // The plus sign makes SQLite look through the questions of the page. The account of an import can
    // have thousands of questions, and going through them for each new one takes too long.
    const same = `SELECT id FROM questions WHERE page_slug = ?2 AND text = ?3
      ${question.isImport ? '' : "AND +author_id = ?1 AND status IN ('waiting', 'open')"}`;
    const what = [question.authorId, question.pageSlug, details.text] as const;
    try {
      const results = await this.db.batch([
        this.db
          .prepare(
            // The page and the author are NULL if they do not allow the question, and the text is
            // NULL if someone asks the same already, see `repeated`. The table refuses that, so the
            // whole batch fails and queues nothing. It looks at the columns in the order that it
            // has them, so a repeated question is the last thing that it finds.
            `INSERT INTO questions
               (id, page_slug, author_id, text, type, section, status, created_at, published_at)
             VALUES (?4, (SELECT p.slug FROM pages p WHERE p.slug = ?2 AND ${REACHABLE}),
               (SELECT id FROM users WHERE id = ?1 AND status = 'active'
                 AND (?7 = 'waiting' OR trust_level = ?10)),
               IIF(EXISTS (${same}), NULL, ?3), ?5, ?6, ?7, ?8, ?9)`,
          )
          .bind(
            ...what,
            question.id,
            details.type,
            details.section,
            question.status,
            at,
            isOpen ? at : null,
            question.trustLevel,
          ),
        queue.addStatement(isOpen ? renders.targets : [], renders.heldUntil),
        siteVersionStatement(this.db),
      ]);
      return { status: 'stored', version: versionIn(results.at(-1)) };
    } catch (error) {
      if (String(error).includes('questions.author_id')) return { status: 'refused' };
      if (String(error).includes('questions.page_slug')) return { status: 'no-page' };
      if (!String(error).includes('questions.text')) throw error;
      const id = await this.db
        .prepare(`${same} LIMIT 1`)
        .bind(...what)
        .first<string>('id');
      // The other question is not open anymore since a moment ago, so this one can go in.
      return id === null ? this.insert(question, queue, renders) : { status: 'repeated', id };
    }
  }

  /**
   * Does what a reviewer, a moderator, an admin or the author decided, writes the audit row, and
   * queues the page of the question, in one transaction. `question` is the question as that person
   * saw it.
   */
  async change(
    question: Pick<Question, 'id' | 'version' | 'status' | 'closedAs' | 'answerCount'>,
    step: QuestionStep,
    by: { actorId: string; reason: string; region: string | null; now: Date; newId: () => string },
    queue: D1RenderQueue,
    renders: QuestionRenders,
  ): Promise<QuestionDecision> {
    if (!canDecideFrom(step, question)) return { status: 'conflict' };
    const after = questionAfter(step, question);
    const hasAnswers = answersNeeded(step);
    const at = by.now.toISOString();
    try {
      const results = await this.db.batch([
        // The actor is NULL if the account may not do this anymore, and the target is NULL if
        // someone else changed the question, or if the step doesn't fit its answers anymore. The
        // table refuses both, so the whole batch fails.
        this.db
          .prepare(
            `INSERT INTO audit_log (id, action, ip_region, created_at, detail, actor_id, target)
             VALUES (?1, ?2, ?3, ?4, ?5,
               (SELECT id FROM users WHERE id = ?6 AND status = 'active'
                 AND IIF(?2 = '${AUDIT_PREFIX}withdraw',
                   id = (SELECT author_id FROM questions WHERE id = ?8),
                   trust_level IN (SELECT value FROM json_each(?7)))),
               (SELECT q.id FROM questions q WHERE q.id = ?8 AND q.version = ?9 AND q.status = ?10
                 AND (?11 IS NULL OR ?11 = ${HAS_ANSWER})))`,
          )
          .bind(
            by.newId(),
            `${AUDIT_PREFIX}${step}`,
            by.region,
            at,
            JSON.stringify({ status: [question.status, after.status], reason: by.reason }),
            by.actorId,
            JSON.stringify(TRUST_LEVELS.filter((level) => mayDecideQuestion(level, step))),
            question.id,
            question.version,
            question.status,
            hasAnswers === undefined ? null : Number(hasAnswers),
          ),
        this.db
          .prepare(
            `UPDATE questions SET status = ?1, closed_as = ?2,
               closed_at = IIF(?2 IS NULL, NULL, COALESCE(closed_at, ?3)),
               published_at = IIF(?1 = 'open', COALESCE(published_at, ?3), published_at),
               version = version + 1
             WHERE id = ?4`,
          )
          .bind(after.status, after.closedAs, at, question.id),
        queue.addStatement(renders.targets, renders.heldUntil),
        siteVersionStatement(this.db),
      ]);
      return { status: 'changed', version: versionIn(results.at(-1)) };
    } catch (error) {
      if (String(error).includes('audit_log.actor_id')) return { status: 'refused' };
      if (String(error).includes('audit_log.target')) return { status: 'conflict' };
      throw error;
    }
  }

  private async list(statement: D1PreparedStatement): Promise<Question[]> {
    return (await statement.all<QuestionRow>()).results.map(toQuestion);
  }

  private async answered(statement: D1PreparedStatement): Promise<Map<string, AnsweredQuestion[]>> {
    const { results } = await statement.all<{
      revision_id: string;
      question_id: string;
      text: string | null;
    }>();
    const byRevision = new Map<string, AnsweredQuestion[]>();
    for (const { revision_id, question_id, text } of results)
      byRevision.set(revision_id, [
        ...(byRevision.get(revision_id) ?? []),
        { id: question_id, text },
      ]);
    return byRevision;
  }
}

/** The start of the actions in the audit log, for example `question.hide`. */
const AUDIT_PREFIX = 'question.';

/** For a query on `questions q`. */
const HAS_ANSWER = `EXISTS (SELECT 1 FROM question_answers a
  WHERE a.question_id = q.id AND a.status = 'published')`;

/** The same as `HAS_ANSWER`, for a query that starts from the answers. */
const IS_ANSWERED = `q.id IN (SELECT question_id FROM question_answers WHERE status = 'published')`;

const selectWith = (more: string) => `SELECT q.id, q.page_slug, p.title, q.author_id,
    u.display_name, q.text, q.type, q.section, q.status, q.closed_as, q.version, q.created_at,
    q.published_at, q.closed_at,
    (SELECT COUNT(*) FROM question_answers a WHERE a.question_id = q.id AND a.status = 'published')
      AS answer_count${more && `, ${more}`}
  FROM questions q JOIN pages p ON p.slug = q.page_slug JOIN users u ON u.id = q.author_id`;

const SELECT = selectWith('');

/** The copy of the text shows only as long as everyone may see the question itself. */
const ANSWERED = `SELECT e.revision_id, e.question_id,
    IIF(q.status IN ('open', 'closed'), e.text, NULL) AS text
  FROM question_edits e JOIN questions q ON q.id = e.question_id`;

interface QuestionRow {
  id: string;
  page_slug: string;
  title: string;
  author_id: string;
  display_name: string;
  text: string;
  type: QuestionType;
  section: string | null;
  status: QuestionStatus;
  closed_as: QuestionOutcome | null;
  version: number;
  created_at: string;
  published_at: string | null;
  closed_at: string | null;
  answer_count: number;
}

function toQuestion(row: QuestionRow): Question {
  return {
    id: row.id,
    pageSlug: row.page_slug,
    pageTitle: row.title,
    authorId: row.author_id,
    authorName: row.display_name,
    text: row.text,
    type: row.type,
    section: row.section,
    status: row.status,
    closedAs: row.closed_as,
    version: row.version,
    createdAt: row.created_at,
    publishedAt: row.published_at,
    closedAt: row.closed_at,
    answerCount: row.answer_count,
  };
}
