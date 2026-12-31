// Paths that two files which import each other need.

/** The account page of the visitor. */
export const ACCOUNT_PATH = '/account';

/** The page of one edit of a page, with what it changed. */
export function revisionPath(slug: string, revisionId: string): string {
  return `/edit/${slug}/revisions/${revisionId}`;
}
