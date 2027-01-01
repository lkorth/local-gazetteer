import type { RevisionStatus } from '@local-gazetteer/core';
import { formFromSource } from '@local-gazetteer/core';
import type { OwnEdit } from '@local-gazetteer/render';
import { COMBINED_AS, REPLACED, WAITING, visible } from './d1-repository.js';

/** The edits of one account, for the pages that show people their own (decision 0022). */
export class D1OwnEdits {
  constructor(private readonly db: D1Database) {}

  /** One part of the edits, newest first. */
  async list(
    authorId: string,
    { limit, offset = 0, onlyWaiting = false }: OwnEditsQuery,
  ): Promise<OwnEdit[]> {
    const { results } = await this.db
      .prepare(
        // A page that is not published has no row in `pages`, so its title is in the edit.
        `SELECT r.id, r.page_slug, ${visible('summary')} AS summary, r.hidden, r.status,
           ${onlyWaiting ? '0' : REPLACED} AS replaced, ${COMBINED_AS} AS combined_as,
           r.created_at, p.title,
           IIF(p.slug IS NULL, ${visible('source')}, NULL) AS source
         FROM revisions r LEFT JOIN pages p ON p.slug = r.page_slug
         WHERE r.author_id = ? ${onlyWaiting ? `AND ${WAITING}` : ''}
         ORDER BY r.created_at DESC, r.id DESC LIMIT ? OFFSET ?`,
      )
      .bind(authorId, limit, offset)
      .all<OwnEditRow>();
    return results.map((row) => ({
      id: row.id,
      slug: row.page_slug,
      title: row.title ?? titleInSource(row.source ?? '', row.page_slug),
      summary: row.summary,
      status: row.status,
      replaced: row.replaced === 1,
      ...(row.combined_as !== null && { combinedAs: row.combined_as }),
      hidden: row.hidden === 1,
      createdAt: row.created_at,
    }));
  }

  async countWaiting(authorId: string): Promise<number> {
    const count = await this.db
      .prepare(`SELECT COUNT(*) AS n FROM revisions r WHERE r.author_id = ? AND ${WAITING}`)
      .bind(authorId)
      .first<number>('n');
    return count ?? 0;
  }
}

/** The title that the source of a page has, or its slug if there is none. */
export function titleInSource(source: string, slug: string): string {
  return formFromSource(source).title || slug;
}

interface OwnEditsQuery {
  limit: number;
  offset?: number;
  onlyWaiting?: boolean;
}

interface OwnEditRow {
  id: string;
  page_slug: string;
  summary: string | null;
  status: RevisionStatus;
  replaced: number;
  combined_as: string | null;
  hidden: number;
  created_at: string;
  title: string | null;
  source: string | null;
}
