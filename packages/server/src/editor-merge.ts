import type {
  GazetteerConfig,
  MergeChoice,
  PageFormFields,
  StoredRevision,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  diffHunks,
  diffLines,
  isConflictId,
  mergeConflicts,
  mergePages,
  mergedFields,
  referenceDoubts,
  sourceFromForm,
} from '@local-gazetteer/core';
import type { EditorView, MergeChoices } from '@local-gazetteer/render';
import { CHOICE_PREFIX } from '@local-gazetteer/render';
import type { D1PageRepository } from './d1-repository.js';
import type { PublishedPage } from './revision-text.js';
import { changesFrom } from './revision-text.js';

/** Putting the changes of two people together in the editor (decision 0035). */

/** What the author started from. */
export type MergeBase =
  /** A page that didn't exist yet, so both versions are new. */
  | 'new-page'
  /** Null if the form names no version of this page that ever went live. */
  | StoredRevision
  | null;

interface EditedPage {
  slug: string;
  base: MergeBase;
  current: PublishedPage;
  mine: { source: string; fields: PageFormFields };
  viewerId: string;
  since: 'opened' | 'sent';
  /** What the author chose so far. */
  choices: MergeChoices;
}

/** What the form shows after the page changed. */
export type MergedView = Required<Pick<EditorView, 'fields' | 'baseRevisionId' | 'errors'>> &
  Pick<EditorView, 'merge' | 'conflict'>;

/**
 * The form for an author whose page changed in the meantime. Without a conflict, or with an answer to
 * each one, it has the changes of everyone and starts from the current version. Otherwise it keeps
 * the text of the author and what it started from, so nothing is lost until the author decides.
 *
 * Without the text of the base, nobody can say who changed what. The form then starts from the
 * current version with the text of the author, who reads that, and a comparison if there can be
 * one. That's also so if a moderator hid the base: its lines would show in a conflict.
 */
export async function mergedView(
  repo: D1PageRepository,
  config: GazetteerConfig,
  vocabulary: Vocabulary,
  { slug, base, current, mine, viewerId, since, choices }: EditedPage,
): Promise<MergedView> {
  const { currentRevisionId } = current.page;
  const isNew = base === 'new-page';
  if (!isNew && (!base || base.hidden || current.source === null))
    return {
      fields: mine.fields,
      baseRevisionId: currentRevisionId,
      errors: [],
      conflict: {
        hunks: changesFrom(base, current.source ?? ''),
        ...(since === 'sent' && { source: 'since-sent' as const }),
      },
    };
  const before = isNew ? '' : base.source;
  const theirs = current.source ?? '';
  const merge = mergePages(before, theirs, mine.source);
  const conflicts = mergeConflicts(merge);
  const merged = mergedFields(merge, choices);
  const view = {
    people: await peopleSince(
      repo,
      slug,
      // An edit that went live together with newer changes isn't in the line of the page itself.
      isNew ? null : base.combinedAs ? base.parentRevisionId : base.id,
      currentRevisionId,
      viewerId,
    ),
    since,
    hunks: diffHunks(diffLines(before, theirs)),
  };
  if (!merged)
    return {
      fields: mine.fields,
      baseRevisionId: isNew ? null : base.id,
      errors: [],
      merge: { ...view, conflicts },
    };
  // The answers can lead to a page that the site doesn't take, such as one with too many place types.
  const built = sourceFromForm(merged, theirs, config, vocabulary);
  return {
    fields: merged,
    baseRevisionId: currentRevisionId,
    errors: built.ok ? [] : built.errors,
    merge: {
      ...view,
      conflicts: [],
      isChosen: conflicts.length > 0,
      isPublished: built.ok && built.source === theirs,
      renamed: merge.text.renamed,
      ...referenceDoubts(merge.text, choices),
    },
  };
}

/** Versions to go through for the names. With more changes than this, some names are missing. */
const MOST_VERSIONS = 200;

/** The names of the people who published a version after `baseId`, without the viewer. */
async function peopleSince(
  repo: D1PageRepository,
  slug: string,
  baseId: string | null,
  currentId: string,
  viewerId: string,
): Promise<string[]> {
  const history = await repo.pageHistory(slug, MOST_VERSIONS);
  const byId = new Map(history.map((version) => [version.id, version]));
  const names = new Map<string, string>();
  for (let version = byId.get(currentId); version && version.id !== baseId;) {
    if (version.authorId !== viewerId) names.set(version.authorId, version.authorName);
    version = byId.get(version.parentRevisionId ?? '');
  }
  return [...names.values()].reverse();
}

/** The most choices that a form can have. No page has that many conflicts. */
const MOST_CHOICES = 1000;

/**
 * What the author chose in the form, by the id of the conflict. The next form has the names again, so
 * only those that a form of the site can have count.
 */
export function choicesFromForm(form: Record<string, unknown>): MergeChoices {
  const isChoice = (value: unknown): value is MergeChoice =>
    value === 'theirs' || value === 'mine' || value === 'both';
  return Object.fromEntries(
    Object.entries(form)
      .filter(([name]) => name.startsWith(CHOICE_PREFIX))
      .flatMap(([name, value]) => {
        const id = name.slice(CHOICE_PREFIX.length);
        return isConflictId(id) && isChoice(value) ? [[id, value] as const] : [];
      })
      .slice(0, MOST_CHOICES),
  );
}
