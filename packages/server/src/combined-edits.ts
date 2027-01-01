import type {
  GazetteerConfig,
  RevisionRecord,
  StoredRevision,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  mergeConflicts,
  mergePages,
  mergedFields,
  parsePageSource,
  routesFor,
  sourceFromForm,
} from '@local-gazetteer/core';
import { sha256Hex } from './accounts.js';
import type { PublishedPage } from './revision-text.js';

/** What a reviewer can do with an edit whose page changed after it was sent (decision 0035). */
export type CombinedEdit =
  | {
      kind: 'ready';
      /** The page as it is now, with the changes of the edit. */
      source: string;
      seen: SeenEdit;
    }
  /** Both changed the same part, so a person has to decide. */
  | { kind: 'overlap' }
  /** The page has everything that the edit changes. */
  | { kind: 'contained' }
  /** Together, they make a page that the site doesn't take. */
  | { kind: 'invalid'; errors: string[] }
  /** A moderator hid the version that the edit started from, so nobody can say what it changed. */
  | { kind: 'unknown' };

/** What a reviewer had on the screen. An approval is good only for that. */
export interface SeenEdit {
  /** The version of the page that the changes of the edit were added to. */
  currentRevisionId: string;
  /** The SHA-256 of the result. A new release can add the changes in another way. */
  hash: string;
}

/** `base` is the version that the edit started from, or null if the page didn't exist yet. */
export async function combineWithPage(
  config: GazetteerConfig,
  vocabulary: Vocabulary,
  base: StoredRevision | null,
  current: PublishedPage,
  edit: RevisionRecord,
): Promise<CombinedEdit> {
  if (base?.hidden || current.source === null) return { kind: 'unknown' };
  const merge = mergePages(base?.source ?? '', current.source, edit.source);
  if (mergeConflicts(merge).length) return { kind: 'overlap' };
  const fields = mergedFields(merge);
  if (!fields) return { kind: 'overlap' };
  const built = sourceFromForm(fields, current.source, config, vocabulary);
  if (!built.ok) return { kind: 'invalid', errors: built.errors };
  if (built.source === current.source) return { kind: 'contained' };
  const parsed = parsePageSource(built.source, config, vocabulary);
  const errors = parsed.ok
    ? routesFor(config).checkPage(edit.slug, parsed.value.frontmatter, vocabulary)
    : parsed.errors;
  if (errors.length) return { kind: 'invalid', errors };
  return {
    kind: 'ready',
    source: built.source,
    seen: {
      currentRevisionId: current.page.currentRevisionId,
      hash: await sha256Hex(built.source),
    },
  };
}
