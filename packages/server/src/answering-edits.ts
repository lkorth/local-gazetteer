import type { RevisionRecord } from '@local-gazetteer/core';

/**
 * Closes the questions that the author of an edit ticked, in the transaction that publishes the
 * edit. The first statement notes which question the edit answered, with a copy of its text.
 *
 * Only questions that are open on this page count. If someone closed, hid or withdrew one while the
 * author was writing, or while the edit waited for review, nothing happens to it, and the edit goes
 * live all the same. The row of the revision has to exist already.
 */
export function closeAnsweredStatements(
  db: D1Database,
  revision: Pick<RevisionRecord, 'id' | 'slug' | 'questionIds'>,
  publishedAt: string,
): D1PreparedStatement[] {
  if (!revision.questionIds?.length) return [];
  const open = `status = 'open' AND page_slug = ?1 AND id IN (SELECT value FROM json_each(?2))`;
  const ids = JSON.stringify(revision.questionIds);
  return [
    db
      .prepare(
        `INSERT INTO question_edits (question_id, revision_id, text, created_at)
         SELECT id, ?3, text, ?4 FROM questions WHERE ${open}`,
      )
      .bind(revision.slug, ids, revision.id, publishedAt),
    db
      .prepare(
        `UPDATE questions SET status = 'closed', closed_as = 'answered', closed_at = ?3,
           version = version + 1 WHERE ${open}`,
      )
      .bind(revision.slug, ids, publishedAt),
  ];
}
