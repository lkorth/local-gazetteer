import type { DiffHunk, PageRecord, PageRepository, StoredRevision } from '@local-gazetteer/core';
import { diffHunks, diffLines } from '@local-gazetteer/core';

/** Reading the text of versions, some of which are hidden (decision 0031). */

export interface PublishedPage {
  page: PageRecord;
  /** Null only if the database has lost the version. */
  source: string | null;
}

/** How often someone can publish and hide a version of one page during a single read. */
const TRIES = 5;

/**
 * A page with its text. Nobody can hide the current version. If this finds a hidden one, someone
 * published a newer version and hid that one between the two queries, so it reads the page again.
 */
export async function loadPublished(
  repo: Pick<PageRepository, 'getPage' | 'getRevision'>,
  slug: string,
): Promise<PublishedPage | null> {
  for (let i = 0; i < TRIES; i++) {
    const page = await repo.getPage(slug);
    if (!page) return null;
    const revision = await repo.getRevision(page.currentRevisionId);
    if (!revision?.hidden) return { page, source: revision?.source ?? null };
  }
  throw new Error(`The current version of "${slug}" is hidden`);
}

/**
 * What changed from one version to a text, or null if the version is hidden, because a comparison shows
 * the lines of both sides. Without a version, all of the text is new.
 */
export function changesFrom(before: StoredRevision | null, after: string): DiffHunk[] | null {
  return before?.hidden ? null : diffHunks(diffLines(before?.source ?? '', after));
}
