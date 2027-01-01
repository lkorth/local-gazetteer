import { checkReason } from './accounts.js';
import { diffLines, splitLines } from './diff.js';
import type { RevisionStatus, TrustLevel } from './page.js';
import { slugify } from './slug.js';

/** Hiding the text of old versions of a page (decision 0031). */

/** Hiding has to be quick when someone's private details are in the history, so moderators do it. */
export function canHideVersions(trustLevel: TrustLevel): boolean {
  return trustLevel === 'moderator' || trustLevel === 'admin';
}

/** The text was hidden for a reason, so as few people as possible read it. Its author doesn't. */
export function canReadHiddenVersions(trustLevel: TrustLevel): boolean {
  return trustLevel === 'admin';
}

/** Showing someone's address again does harm, and hiding too much does little. */
export function canShowVersions(trustLevel: TrustLevel): boolean {
  return trustLevel === 'admin';
}

/** What moderators and admins did with a version. To read means to read the hidden text. */
export type VersionStep = 'hide' | 'show' | 'read';

/** A time when someone did that, from the audit log. */
export interface VersionChange {
  step: VersionStep;
  actorName: string;
  at: string;
  /** Empty for a reading, which needs none. */
  reason: string;
}

/** What `versionsWithText` needs to know about a version. */
export interface PageVersion {
  id: string;
  parentRevisionId: string | null;
  authorId: string;
  status: RevisionStatus;
  /** The edit that went live in this version (decision 0035). */
  combines?: string;
}

const wentLive = ({ status }: PageVersion) => status === 'published' || status === 'reverted';

/**
 * The versions that can have the same text as the version `id` because of how they came about, so that
 * a moderator can hide all of them at once. Each version holds the whole page. `history` has every
 * version of the page in the order in which they were sent, and so has the result. Copies of the text
 * in other versions are found by their lines (`linesToFind`).
 *
 * After a published version, that's every later one before the current version, with the edits that
 * never went live and started from one of them, and what their authors sent after that. For every
 * version, it's also all edits of the same author that never went live. An edit that went live together
 * with newer changes also has the versions after that. The current version is never
 * in the result, so nothing can be hidden if `id` is the current one.
 */
export function versionsWithText<T extends PageVersion>(history: readonly T[], id: string): T[] {
  const start = history.find((version) => version.id === id);
  if (!start) return [];
  if (!wentLive(start)) {
    const live = history.find((version) => version.combines === id);
    const later = new Set(live ? versionsWithText(history, live.id) : []);
    return history.filter((v) => later.has(v) || (!wentLive(v) && v.authorId === start.authorId));
  }

  // At most one live version follows another one (the index `revisions_one_child`).
  const next = new Map(history.filter(wentLive).map((v) => [v.parentRevisionId, v]));
  const range = new Set<string>();
  for (let v: T | undefined = start; v && next.has(v.id); v = next.get(v.id)) range.add(v.id);
  if (!range.size) return [];

  /** The author, and others whose edits started from one of these versions. They go on from their own text. */
  const authors = new Set([start.authorId]);
  return history.filter((v) => {
    if (wentLive(v)) return range.has(v.id);
    if (v.parentRevisionId !== null && range.has(v.parentRevisionId)) authors.add(v.authorId);
    return authors.has(v.authorId);
  });
}

/** Parts of the frontmatter that hold a choice from a list of the site, and no words of the author. */
const CHOICES = new Set([
  'type',
  'place_type',
  'other_place_types',
  'event_categories',
  'former',
  'area',
  'tags',
]);

/**
 * The lines of a version that can say something about a person or a place, each one once and without
 * the spaces around it. Leaves out lines without a letter or a number, the names of fields and choices
 * from a list.
 */
function tellingLines(source: string): string[] {
  const lines = splitLines(source).map((line) => ({ line, text: line.trim() }));
  const end = lines[0]?.text === '---' ? lines.findIndex(({ text }, i) => i && text === '---') : -1;
  let isChoice = false;
  const telling = lines.filter(({ line, text }, i) => {
    if (!/[\p{L}\p{N}]/u.test(text)) return false;
    if (i >= end) return true;
    const field = /^([a-z_]+):/.exec(line)?.[1];
    if (field) isChoice = CHOICES.has(field);
    return !isChoice && !/^[a-z_]+:$/.test(text);
  });
  return [...new Set(telling.map(({ text }) => text))];
}

/**
 * The lines to look for in the other versions of the page, to find copies of what this version
 * brought: the ones that neither the version before it nor the current one has. The title doesn't count
 * if it only says what the web address says.
 */
export function linesToFind(
  slug: string,
  { version, before, current }: { version: string; before: string; current: string },
): string[] {
  const known = new Set([before, current].flatMap(splitLines).map((line) => line.trim()));
  const name = slug.split('/').at(-1);
  return tellingLines(version).filter(
    (line) => !known.has(line) && !(line.startsWith('title:') && slugify(line.slice(6)) === name),
  );
}

/**
 * The lines that a version added to the one before it and that the page still has. Spaces around a
 * line don't count, and neither do lines that say nothing.
 */
export function addedLinesStillIn(current: string, before: string, version: string): string[] {
  const there = new Set(splitLines(current).map((line) => line.trim()));
  const added = new Set(
    diffLines(before, version)
      .filter((line) => line.kind === 'added')
      .map((line) => line.text.trim()),
  );
  return tellingLines(version).filter((line) => added.has(line) && there.has(line));
}

/** Checks what a moderator sent. `chosen` are the versions to hide. */
export function checkHiding(
  chosen: readonly string[],
  reasonInput: string,
): { reason: string; errors: string[] } {
  const { reason, errors } = checkReason(reasonInput, 'moderators');
  return {
    reason,
    errors: [...(chosen.length ? [] : ['Choose at least one version to hide.']), ...errors],
  };
}
