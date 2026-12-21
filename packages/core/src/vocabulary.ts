/**
 * The vocabulary: the words that classify pages (decision 0010). It lives in D1, not in the
 * configuration, so admins and moderators can change it without a deploy. A new instance
 * starts from the engine's defaults, changed by its seed file.
 *
 * This module holds the kinds that exist so far: groups and the place types inside them.
 */
import type { TaxonomyEntry } from './config.js';
import { DEFAULT_VOCABULARY } from './default-vocabulary.js';
import { isValidSlug } from './slug.js';

/** A group of place types, such as "Food and drink". Its listing shows all its places. */
export type PlaceTypeGroup = TaxonomyEntry;

/** A kind of place, such as "Café", inside one group. */
export interface PlaceType extends TaxonomyEntry {
  /** Slug of the group the type belongs to. */
  group: string;
  /** Other words people use for it, for the editor's search. Lower case, English. */
  terms: readonly string[];
}

/** The active vocabulary, in display order. */
export interface Vocabulary {
  groups: readonly PlaceTypeGroup[];
  placeTypes: readonly PlaceType[];
}

/** An entry of a seed file. A missing field keeps the default's value. */
export type SeedGroup = { slug: string } & Partial<Omit<PlaceTypeGroup, 'slug'>>;
export type SeedPlaceType = { slug: string } & Partial<Omit<PlaceType, 'slug'>>;

/**
 * An instance's starting vocabulary, from `gazetteer.seed.ts`. The bootstrap command loads
 * it into an empty database once. After that, D1 holds the vocabulary.
 */
export interface VocabularySeed {
  /** Start from the engine's default groups and place types. Default: true. */
  defaults?: boolean;
  /** Slugs of default groups and place types to leave out. */
  remove?: readonly string[];
  /**
   * Groups to add, or defaults to change. An entry with a default's slug replaces the
   * fields it sets. A new name without a plural drops the default's plural. A new entry
   * needs a name.
   */
  groups?: readonly SeedGroup[];
  /** Place types to add, or defaults to change, like `groups`. A new type needs a group. */
  placeTypes?: readonly SeedPlaceType[];
}

/** Identity function that gives a seed file its type. */
export function defineSeed(seed: VocabularySeed): VocabularySeed {
  return seed;
}

/**
 * The vocabulary that a seed describes: the defaults, without the removed entries, with
 * the seed's changes, then the seed's new entries at the end. Throws if the result is not
 * valid, with every problem in the message.
 */
export function vocabularyFromSeed(seed: VocabularySeed = {}): Vocabulary {
  const base = seed.defaults === false ? { groups: [], placeTypes: [] } : DEFAULT_VOCABULARY;
  const removed = new Set(seed.remove ?? []);
  const problems: string[] = [];
  for (const slug of removed) {
    const known = [...base.groups, ...base.placeTypes].some((e) => e.slug === slug);
    if (!known) problems.push(`remove: "${slug}" is not a default group or place type`);
  }
  const groups = merge(base.groups, seed.groups ?? [], removed, (entry) => {
    const { slug, name, plural } = entry;
    if (name === undefined) return null;
    return plural === undefined ? { slug, name } : { slug, name, plural };
  });
  const placeTypes = merge(base.placeTypes, seed.placeTypes ?? [], removed, (entry) => {
    const { slug, name, plural, group, terms } = entry;
    if (name === undefined || group === undefined) return null;
    const type: PlaceType = { slug, name, group, terms: terms ?? [] };
    return plural === undefined ? type : { ...type, plural };
  });
  problems.push(...groups.problems, ...placeTypes.problems);
  const vocabulary = { groups: groups.entries, placeTypes: placeTypes.entries };
  problems.push(...validateVocabulary(vocabulary));
  if (problems.length)
    throw new Error(`The vocabulary seed is not valid:\n- ${problems.join('\n- ')}`);
  return vocabulary;
}

function merge<T extends { slug: string }, S extends { slug: string }>(
  base: readonly T[],
  changes: readonly S[],
  removed: ReadonlySet<string>,
  create: (entry: S) => T | null,
): { entries: T[]; problems: string[] } {
  const problems: string[] = [];
  const bySlug = new Map<string, S>();
  for (const change of changes) {
    if (bySlug.has(change.slug)) problems.push(`"${change.slug}" is in the seed more than once`);
    else if (removed.has(change.slug))
      problems.push(`"${change.slug}" is in remove and also changed: choose one`);
    bySlug.set(change.slug, change);
  }
  const entries = base
    .filter((e) => !removed.has(e.slug))
    .map((e) => {
      const change = bySlug.get(e.slug);
      return change ? changed(e, change) : e;
    });
  const known = new Set(base.map((e) => e.slug));
  for (const change of bySlug.values()) {
    if (known.has(change.slug)) continue;
    const entry = create(change);
    if (entry) entries.push(entry);
    else problems.push(`"${change.slug}" is new, so it needs every field that has no default`);
  }
  return { entries, problems };
}

/** A default with a seed's changes. A plural belongs to a name, so a new name drops it. */
function changed<T extends { slug: string }>(entry: T, change: { slug: string }): T {
  const fields = withoutUndefined(change) as Partial<T> & { name?: string; plural?: string };
  const result = { ...entry, ...fields } as T & { name?: string; plural?: string };
  const renamed = fields.name !== undefined && fields.name !== (entry as { name?: string }).name;
  if (renamed && fields.plural === undefined) delete result.plural;
  return result;
}

function withoutUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * Problems with a vocabulary, as readable sentences. Empty if it is valid. Groups and
 * place types share the `/types/` path, so no slug can name both.
 */
export function validateVocabulary(vocabulary: Vocabulary): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const entries = [
    ...vocabulary.groups.map((e) => ({ kind: 'group', entry: e as TaxonomyEntry })),
    ...vocabulary.placeTypes.map((e) => ({ kind: 'place type', entry: e as TaxonomyEntry })),
  ];
  for (const { kind, entry } of entries) {
    if (!isValidSlug(entry.slug)) problems.push(`${kind} "${entry.slug}" has an invalid slug`);
    else if (seen.has(entry.slug))
      problems.push(`"${entry.slug}" names more than one group or place type`);
    seen.add(entry.slug);
    if (!isTrimmedText(entry.name)) problems.push(`${kind} "${entry.slug}" needs a name`);
    if (entry.plural !== undefined && !isTrimmedText(entry.plural))
      problems.push(`${kind} "${entry.slug}" has an empty plural name`);
  }
  const groups = new Set(vocabulary.groups.map((g) => g.slug));
  for (const type of vocabulary.placeTypes) {
    if (!groups.has(type.group))
      problems.push(`place type "${type.slug}" names group "${type.group}", which does not exist`);
    for (const term of type.terms) {
      if (!isTrimmedText(term) || term !== term.toLowerCase())
        problems.push(
          `place type "${type.slug}" has search word "${term}": use trimmed lower case`,
        );
    }
  }
  return problems;
}

function isTrimmedText(value: string): boolean {
  return value.length > 0 && value === value.trim();
}

/** The place type with this slug, or undefined. */
export function findPlaceType(
  vocabulary: Vocabulary,
  slug: string | undefined,
): PlaceType | undefined {
  return slug === undefined ? undefined : vocabulary.placeTypes.find((t) => t.slug === slug);
}

/** The group with this slug, or undefined. */
export function findGroup(
  vocabulary: Vocabulary,
  slug: string | undefined,
): PlaceTypeGroup | undefined {
  return slug === undefined ? undefined : vocabulary.groups.find((g) => g.slug === slug);
}

/** The place types of a group, in display order. */
export function placeTypesOfGroup(vocabulary: Vocabulary, group: string): PlaceType[] {
  return vocabulary.placeTypes.filter((t) => t.group === group);
}
