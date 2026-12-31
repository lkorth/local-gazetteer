import type {
  Answer,
  AnswerChange,
  AnswerStatus,
  AnswerStep,
  AnswerToQuestion,
  QuestionStatus,
  TrustLevel,
} from '@local-gazetteer/core';
import {
  TRUST_LEVELS,
  answerAfter,
  canDecideAnswerFrom,
  canModerateQuestions,
  mayDecideAnswer,
} from '@local-gazetteer/core';
import { REACHABLE } from './d1-repository.js';
import type { QuestionDecision, QuestionRenders } from './question-repository.js';
import type { D1RenderQueue } from './render-queue.js';
import { siteVersionStatement, versionIn } from './render-queue.js';

/** What the transaction of a new answer needs. */
export interface NewAnswer {
  id: string;
  questionId: string;
  text: string;
  authorId: string;
  /** The level that decided about the status. */
  trustLevel: TrustLevel;
  status: 'waiting' | 'published';
  now: Date;
}

export type AnswerOutcome =
  /** `version` is the site version that the answer left. */
  | { status: 'stored'; version: number }
  /** The same account gave the same answer already, for example with a form sent twice. */
  | { status: 'repeated'; id: string }
  /** The account is suspended, or, for an answer to publish at once, has another role by now. */
  | { status: 'refused' }
  /** The question isn't open anymore, or its page is gone. */
  | { status: 'not-open' };

interface Window {
  limit: number;
  offset?: number;
}

/** The answers in plain words, in D1 (decision 0027). */
export class D1AnswerRepository {
  constructor(private readonly db: D1Database) {}

  /** An answer in any state, with its question in any state. The caller checks who may see them. */
  async find(id: string): Promise<AnswerToQuestion | null> {
    const row = await this.db.prepare(`${SELECT} WHERE a.id = ?`).bind(id).first<AnswerRow>();
    return row ? toAnswer(row) : null;
  }

  /**
   * The answers to a question that readers can see, the oldest first. The caller has read the
   * question, but it can be hidden since then, so this asks for its state again.
   */
  async published(questionId: string): Promise<Answer[]> {
    return this.list(
      this.db
        .prepare(`${SELECT} WHERE a.question_id = ? AND ${PUBLIC} ORDER BY a.created_at, a.id`)
        .bind(questionId),
    );
  }

  /** The answers that readers can see to the open questions of a page, by the id of the question. */
  async onPage(slug: string): Promise<Map<string, Answer[]>> {
    const answers = await this.list(
      this.db
        .prepare(
          // An index has all published answers of the site in this order, and SQLite would go through
          // them. The plus sign and the subquery make it look up the questions of the page first,
          // and then only their published answers.
          `${SELECT} WHERE a.status = 'published' AND a.question_id IN
             (SELECT id FROM questions WHERE page_slug = ? AND status = 'open')
           ORDER BY +a.created_at, a.id`,
        )
        .bind(slug),
    );
    const byQuestion = new Map<string, Answer[]>();
    for (const answer of answers)
      byQuestion.set(answer.questionId, [...(byQuestion.get(answer.questionId) ?? []), answer]);
    return byQuestion;
  }

  /** Every answer to a question, in any state, the oldest first. */
  async all(questionId: string): Promise<AnswerToQuestion[]> {
    return this.list(
      this.db
        .prepare(`${SELECT} WHERE a.question_id = ? ORDER BY a.created_at, a.id`)
        .bind(questionId),
    );
  }

  /**
   * The answers that wait for review, the oldest first. Those to a question that nobody can see
   * come back when a moderator shows the question again.
   */
  async waiting(limit: number): Promise<AnswerToQuestion[]> {
    return this.list(
      this.db.prepare(`${SELECT} WHERE ${WAITING} ORDER BY a.created_at, a.id LIMIT ?`).bind(limit),
    );
  }

  async countWaiting(): Promise<number> {
    const count = await this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM question_answers a JOIN questions q ON q.id = a.question_id
         WHERE ${WAITING}`,
      )
      .first<number>('n');
    return count ?? 0;
  }

  /** The answers of one author, in any state and newest first. */
  async latest({ limit, offset = 0 }: Window, authorId: string): Promise<AnswerToQuestion[]> {
    return this.list(
      this.db
        .prepare(
          `${SELECT} WHERE a.author_id = ? ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?`,
        )
        .bind(authorId, limit, offset),
    );
  }

  /** The decisions about an answer, newest first. */
  async changes(id: string): Promise<AnswerChange[]> {
    const { results } = await this.db
      .prepare(
        `SELECT l.action, l.detail, l.created_at, u.display_name
         FROM audit_log l JOIN users u ON u.id = l.actor_id
         WHERE l.target = ? AND l.action LIKE '${AUDIT_PREFIX}%' ORDER BY l.rowid DESC`,
      )
      .bind(id)
      .all<{ action: string; detail: string; created_at: string; display_name: string }>();
    return results.map((row) => ({
      step: row.action.slice(AUDIT_PREFIX.length) as AnswerStep,
      actorName: row.display_name,
      at: row.created_at,
      reason: (JSON.parse(row.detail) as { reason: string }).reason,
    }));
  }

  /**
   * Adds an answer, and queues the page of its question if everyone sees the answer at once. The
   * database decides in the end, because an admin can change the account, and someone can close or
   * hide the question, during the request.
   */
  async insert(
    answer: NewAnswer,
    queue: D1RenderQueue,
    renders: QuestionRenders,
  ): Promise<AnswerOutcome> {
    const isPublished = answer.status === 'published';
    const same = `SELECT id FROM question_answers WHERE author_id = ?1 AND question_id = ?2
      AND text = ?3 AND status IN ('waiting', 'published')`;
    const what = [answer.authorId, answer.questionId, answer.text] as const;
    try {
      const results = await this.db.batch([
        this.db
          .prepare(
            // A value is NULL if it does not allow the answer: the author, then the text if the
            // author gave this answer already, then the question if it takes no answers. The table
            // refuses the first one in the order of its columns, so the whole batch fails and
            // queues nothing. The text comes before the question: if someone closed the question
            // since the first form arrived, the second one still finds the answer.
            `INSERT INTO question_answers (id, author_id, text, question_id, status, created_at)
             VALUES (?4,
               (SELECT id FROM users WHERE id = ?1 AND status = 'active'
                 AND (?5 = 'waiting' OR trust_level = ?7)),
               IIF(EXISTS (${same}), NULL, ?3),
               (SELECT q.id FROM questions q JOIN pages p ON p.slug = q.page_slug
                 WHERE q.id = ?2 AND q.status = 'open' AND ${REACHABLE}),
               ?5, ?6)`,
          )
          .bind(...what, answer.id, answer.status, answer.now.toISOString(), answer.trustLevel),
        queue.addStatement(isPublished ? renders.targets : [], renders.heldUntil),
        siteVersionStatement(this.db),
      ]);
      return { status: 'stored', version: versionIn(results.at(-1)) };
    } catch (error) {
      if (String(error).includes('question_answers.author_id')) return { status: 'refused' };
      if (String(error).includes('question_answers.question_id')) return { status: 'not-open' };
      if (!String(error).includes('question_answers.text')) throw error;
      const id = await this.db
        .prepare(`${same} LIMIT 1`)
        .bind(...what)
        .first<string>('id');
      // Someone took the other answer off the site a moment ago, so this one can go in.
      return id === null ? this.insert(answer, queue, renders) : { status: 'repeated', id };
    }
  }

  /**
   * Does what a reviewer, a moderator, an admin or the author decided, writes the audit row, and
   * queues the page of the question, in one transaction. `answer` is the answer as that person saw
   * it.
   */
  async change(
    answer: Pick<Answer, 'id' | 'version' | 'status'>,
    step: AnswerStep,
    by: { actorId: string; reason: string; region: string | null; now: Date; newId: () => string },
    queue: D1RenderQueue,
    renders: QuestionRenders,
  ): Promise<QuestionDecision> {
    if (!canDecideAnswerFrom(step, answer.status)) return { status: 'conflict' };
    const after = answerAfter(step);
    try {
      const results = await this.db.batch([
        // The actor is NULL if the account may not do this anymore. The target is NULL if someone
        // else changed the answer, or took its question off the site: then only moderators decide,
        // as in `canReviewAnswer`. The table refuses both, so the whole batch fails.
        this.db
          .prepare(
            `INSERT INTO audit_log (id, action, ip_region, created_at, detail, actor_id, target)
             VALUES (?1, ?2, ?3, ?4, ?5,
               (SELECT id FROM users WHERE id = ?6 AND status = 'active'
                 AND IIF(?2 = '${AUDIT_PREFIX}withdraw',
                   id = (SELECT author_id FROM question_answers WHERE id = ?8),
                   trust_level IN (SELECT value FROM json_each(?7)))),
               (SELECT a.id FROM question_answers a JOIN questions q ON q.id = a.question_id
                 WHERE a.id = ?8 AND a.version = ?9 AND a.status = ?10
                   AND (?2 = '${AUDIT_PREFIX}withdraw' OR q.status IN ('open', 'closed')
                     OR (SELECT trust_level FROM users WHERE id = ?6)
                       IN (SELECT value FROM json_each(?11)))))`,
          )
          .bind(
            by.newId(),
            `${AUDIT_PREFIX}${step}`,
            by.region,
            by.now.toISOString(),
            JSON.stringify({ status: [answer.status, after], reason: by.reason }),
            by.actorId,
            JSON.stringify(TRUST_LEVELS.filter((level) => mayDecideAnswer(level, step))),
            answer.id,
            answer.version,
            answer.status,
            JSON.stringify(TRUST_LEVELS.filter(canModerateQuestions)),
          ),
        this.db
          .prepare('UPDATE question_answers SET status = ?, version = version + 1 WHERE id = ?')
          .bind(after, answer.id),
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

  private async list(statement: D1PreparedStatement): Promise<AnswerToQuestion[]> {
    return (await statement.all<AnswerRow>()).results.map(toAnswer);
  }
}

/** The start of the actions in the audit log, for example `answer.hide`. */
const AUDIT_PREFIX = 'answer.';

/** An answer shows only as long as everyone may see its question. */
const PUBLIC = "a.status = 'published' AND q.status IN ('open', 'closed')";
const WAITING = "a.status = 'waiting' AND q.status IN ('open', 'closed')";

const SELECT = `SELECT a.id, a.question_id, a.author_id, u.display_name, a.text, a.status, a.version,
    a.created_at, q.page_slug, p.title, q.text AS question, q.status AS question_status
  FROM question_answers a JOIN questions q ON q.id = a.question_id
    JOIN pages p ON p.slug = q.page_slug JOIN users u ON u.id = a.author_id`;

interface AnswerRow {
  id: string;
  question_id: string;
  author_id: string;
  display_name: string;
  text: string;
  status: AnswerStatus;
  version: number;
  created_at: string;
  page_slug: string;
  title: string;
  question: string;
  question_status: QuestionStatus;
}

function toAnswer(row: AnswerRow): AnswerToQuestion {
  return {
    id: row.id,
    questionId: row.question_id,
    authorId: row.author_id,
    authorName: row.display_name,
    text: row.text,
    status: row.status,
    version: row.version,
    createdAt: row.created_at,
    question: {
      id: row.question_id,
      pageSlug: row.page_slug,
      pageTitle: row.title,
      text: row.question,
      status: row.question_status,
    },
  };
}
