import type { EntryKind, Tag, Vocabulary } from './vocabulary.js';
import { descriptionSlug, prefixOf } from './vocabulary.js';

/** An active entry, as the editor script gets it to suggest tags, place types and links. */
export interface EntrySuggestion {
  /** The storage slug, which is also what a wiki link names, for example `types/cafe`. */
  path: string;
  name: string;
  plural?: string;
  /** For a place type: the name of its group. */
  group?: string;
  /** Other words that find the entry: search words, and names of entries it replaces. */
  terms: string[];
  /** For a tag: the number of pages that show it. */
  pages?: number;
}

/**
 * Every active entry, with the words that find it. `tagPages` holds the number of pages of
 * each tag, by slug.
 */
export function entrySuggestions(
  vocabulary: Vocabulary,
  tagPages: ReadonlyMap<string, number>,
): EntrySuggestion[] {
  const suggestion = (
    kind: EntryKind,
    entry: Tag & { plural?: string },
    terms: readonly string[] = [],
  ) => {
    const replaced = (vocabulary.retired ?? []).filter(
      (e) => e.replacement === entry.slug && prefixOf(e.kind) === prefixOf(kind),
    );
    return {
      path: descriptionSlug(prefixOf(kind), entry.slug),
      name: entry.name,
      ...(entry.plural ? { plural: entry.plural } : {}),
      terms: [...new Set([...terms, ...replaced.flatMap((e) => [e.name, ...(e.terms ?? [])])])],
    };
  };
  const groupNames = new Map(vocabulary.groups.map((g) => [g.slug, g.name]));
  return [
    ...vocabulary.areas.map((e) => suggestion('area', e)),
    ...vocabulary.groups.map((e) => suggestion('group', e)),
    ...vocabulary.placeTypes.map((e) => ({
      ...suggestion('place-type', e, e.terms),
      group: groupNames.get(e.group) ?? '',
    })),
    ...vocabulary.eventCategories.map((e) => suggestion('event-category', e)),
    ...vocabulary.tags.map((e) => ({
      ...suggestion('tag', e),
      pages: tagPages.get(e.slug) ?? 0,
    })),
  ];
}
