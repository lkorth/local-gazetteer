/**
 * The vocabulary: the words that classify pages (decision 0010). It lives in D1, not in the
 * configuration, so admins and moderators can change it without a deploy. A new instance
 * starts from the engine's defaults, changed by its seed file.
 *
 * The kinds are areas, groups with the place types inside them, event categories, and tags.
 */
import type { TaxonomyEntry } from './config.js';
import { DEFAULT_VOCABULARY } from './default-vocabulary.js';
import type { PlaceTypeFields } from './page.js';
import { placeTypeSlugs } from './page.js';
import type { SchemaPlaceType } from './schema-types.js';
import { isSchemaPlaceType } from './schema-types.js';
import type { EntryPrefix } from './slug.js';
import { isValidSlug, parseEntrySlug, wordsFromSlug } from './slug.js';
import type { PlaceSymbol } from './symbols.js';
import { isPlaceSymbol } from './symbols.js';

/** A part of the locality, such as a neighborhood or a ward. A page belongs to one or none. */
export type Area = TaxonomyEntry;

/** A group of place types, such as "Food and drink". Its listing shows all its places. */
export interface PlaceTypeGroup extends TaxonomyEntry {
  /** Shown beside its name. Left out for a plain dot. */
  symbol?: PlaceSymbol;
}

/** A kind of place, such as "Café", inside one group. */
export interface PlaceType extends TaxonomyEntry {
  /** Slug of the group the type belongs to. */
  group: string;
  /** Other words people use for it, for the editor's search. Lower case, English. */
  terms: readonly string[];
  /** What its places are in structured data. Left out for a plain `Place`. */
  schemaType?: SchemaPlaceType;
  /** Shown beside its name and beside its places. Left out for a plain dot. */
  symbol?: PlaceSymbol;
}

/** A kind of event, such as "Festival". An event can have a few of them. */
export type EventCategory = TaxonomyEntry;

/** A tag that a moderator approved. Its listing shows the pages that name it. */
export type Tag = TaxonomyEntry;

/**
 * A tag that an author typed and readers do not see: no moderator decided yet, or one
 * rejected it. The pages that name it keep it in their source.
 */
export interface UnapprovedTag extends TaxonomyEntry {
  status: 'proposed' | 'rejected';
}

export type EntryKind = 'area' | 'group' | 'place-type' | 'event-category' | 'tag';

/**
 * An entry that is no longer in use. Its slug stays taken, because pages keep naming it. A
 * retired tag with a replacement is an alias of that tag.
 */
export interface RetiredEntry extends TaxonomyEntry {
  kind: EntryKind;
  /** For a place type: the group it was in. */
  group?: string;
  /** For a place type: its search words. */
  terms?: readonly string[];
  /** For a place type: its Schema.org type. */
  schemaType?: SchemaPlaceType;
  /** For a group or a place type: its symbol. */
  symbol?: PlaceSymbol;
  /** Slug of the active entry of the same kind that takes its place. */
  replacement?: string;
}

/** The vocabulary. Its lists hold active entries only, except the last two. */
export interface Vocabulary {
  /** In display order, like the groups, the place types and the event categories. */
  areas: readonly Area[];
  groups: readonly PlaceTypeGroup[];
  placeTypes: readonly PlaceType[];
  eventCategories: readonly EventCategory[];
  /** Sorted by name (`sortTags`). Tags have no display order of their own. */
  tags: readonly Tag[];
  /** Entries no longer in use. Left out when there are none. */
  retired?: readonly RetiredEntry[];
  /** Proposed and rejected tags, sorted by name. Left out when there are none. */
  unapprovedTags?: readonly UnapprovedTag[];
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
  /** The instance's areas, in display order. The engine has no default areas. */
  areas?: readonly Area[];
  /** The instance's event categories, in display order. The engine has no default ones. */
  eventCategories?: readonly EventCategory[];
  /** Tags that are approved from the start. The engine has no default tags. */
  tags?: readonly Tag[];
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
  const base = seed.defaults === false ? EMPTY_VOCABULARY : DEFAULT_VOCABULARY;
  const removed = new Set(seed.remove ?? []);
  const problems: string[] = [];
  for (const slug of removed) {
    const known = [...base.groups, ...base.placeTypes].some((e) => e.slug === slug);
    if (!known) problems.push(`remove: "${slug}" is not a default group or place type`);
  }
  const groups = merge(base.groups, seed.groups ?? [], removed, (entry) => {
    const { slug, name, plural, symbol } = entry;
    if (name === undefined) return null;
    return {
      slug,
      name,
      ...(plural === undefined ? {} : { plural }),
      ...(symbol === undefined ? {} : { symbol }),
    };
  });
  const placeTypes = merge(base.placeTypes, seed.placeTypes ?? [], removed, (entry) => {
    const { slug, name, plural, group, terms, schemaType, symbol } = entry;
    if (name === undefined || group === undefined) return null;
    return {
      slug,
      name,
      group,
      terms: terms ?? [],
      ...(plural === undefined ? {} : { plural }),
      ...(schemaType === undefined ? {} : { schemaType }),
      ...(symbol === undefined ? {} : { symbol }),
    };
  });
  problems.push(...groups.problems, ...placeTypes.problems);
  const plain = ({ slug, name, plural }: TaxonomyEntry) =>
    plural === undefined ? { slug, name } : { slug, name, plural };
  const areas = (seed.areas ?? []).map(plain);
  const eventCategories = (seed.eventCategories ?? []).map(plain);
  const tags = sortTags((seed.tags ?? []).map(({ slug, name }) => ({ slug, name })));
  const vocabulary = {
    areas,
    groups: groups.entries,
    placeTypes: placeTypes.entries,
    eventCategories,
    tags,
  };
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
 * The longest name of an entry. A description page takes the name as its title, and the
 * edit that renames the page quotes it in a summary that must stay short.
 */
export const MAX_ENTRY_NAME_LENGTH = 100;

/**
 * Problems with a vocabulary, as readable sentences. Empty if it is valid. Groups and
 * place types share the `/types/` path, so no slug can name both.
 */
export function validateVocabulary(vocabulary: Vocabulary): string[] {
  const problems: string[] = [];
  const seenPaths = new Set<string>();
  const entries = [
    ...listed('area', vocabulary.areas),
    ...listed('group', vocabulary.groups),
    ...listed('place-type', vocabulary.placeTypes),
    ...listed('event-category', vocabulary.eventCategories),
    ...listed('tag', vocabulary.tags),
  ];
  for (const { prefix, kind, entry } of entries) {
    const path = descriptionSlug(prefix, entry.slug);
    if (!isValidSlug(entry.slug)) problems.push(`${kind} "${entry.slug}" has an invalid slug`);
    else if (seenPaths.has(path))
      problems.push(
        prefix === 'types'
          ? `"${entry.slug}" names more than one group or place type`
          : `${kind} "${entry.slug}" appears more than once`,
      );
    seenPaths.add(path);
    if (!isTrimmedText(entry.name)) problems.push(`${kind} "${entry.slug}" needs a name`);
    // The name is the title of the entry's description page, so it must fit as a title.
    else if (entry.name.length > MAX_ENTRY_NAME_LENGTH)
      problems.push(`${kind} "${entry.slug}" has a name over ${MAX_ENTRY_NAME_LENGTH} characters`);
    if (entry.plural !== undefined && !isTrimmedText(entry.plural))
      problems.push(`${kind} "${entry.slug}" has an empty plural name`);
  }
  const groups = new Set(vocabulary.groups.map((g) => g.slug));
  for (const { slug, symbol } of [...vocabulary.groups, ...vocabulary.placeTypes])
    if (symbol !== undefined && !isPlaceSymbol(symbol))
      problems.push(`"${slug}" has the unknown symbol "${String(symbol)}"`);
  for (const type of vocabulary.placeTypes) {
    if (!groups.has(type.group))
      problems.push(`place type "${type.slug}" names group "${type.group}", which does not exist`);
    if (type.schemaType !== undefined && !isSchemaPlaceType(type.schemaType))
      problems.push(
        `place type "${type.slug}" has the unknown Schema.org type "${String(type.schemaType)}"`,
      );
    for (const term of type.terms) {
      if (!isTrimmedText(term) || term !== term.toLowerCase())
        problems.push(
          `place type "${type.slug}" has search word "${term}": use trimmed lower case`,
        );
    }
  }
  return problems;
}

function listed(kind: EntryKind, entries: readonly TaxonomyEntry[]) {
  return entries.map((entry) => ({ prefix: prefixOf(kind), kind: kindName(kind), entry }));
}

/** A kind in words, for messages: "place type". */
export function kindName(kind: EntryKind): string {
  return kind.replace('-', ' ');
}

function isTrimmedText(value: string): boolean {
  return value.length > 0 && value === value.trim();
}

/** A vocabulary with no entries. */
export const EMPTY_VOCABULARY: Vocabulary = {
  areas: [],
  groups: [],
  placeTypes: [],
  eventCategories: [],
  tags: [],
};

/** The area with this slug, or undefined. */
export function findArea(vocabulary: Vocabulary, slug: string | undefined): Area | undefined {
  return slug === undefined ? undefined : vocabulary.areas.find((a) => a.slug === slug);
}

/** The storage prefix, and so the slug space, of a kind. Groups and place types share one. */
export function prefixOf(kind: EntryKind): EntryPrefix {
  if (kind === 'area') return 'areas';
  if (kind === 'event-category') return 'events';
  return kind === 'tag' ? 'tags' : 'types';
}

/** The retired entry with this slug under a prefix, or undefined. */
export function findRetired(
  vocabulary: Vocabulary,
  prefix: EntryPrefix,
  slug: string,
): RetiredEntry | undefined {
  return vocabulary.retired?.find((e) => e.slug === slug && prefixOf(e.kind) === prefix);
}

/**
 * The slug of the active entry that stands for `slug` today: the slug itself, or the
 * replacement of a retired entry. Undefined for an unknown entry, and for a retired one
 * with no replacement. A replacement is always active, so one step is enough.
 */
export function currentSlug(
  vocabulary: Vocabulary,
  prefix: EntryPrefix,
  slug: string,
): string | undefined {
  if (describedEntry(vocabulary, descriptionSlug(prefix, slug))) return slug;
  return findRetired(vocabulary, prefix, slug)?.replacement;
}

/** The area that a page naming `slug` belongs to today, through a replacement if needed. */
export function currentArea(vocabulary: Vocabulary, slug: string | undefined): Area | undefined {
  return slug === undefined
    ? undefined
    : findArea(vocabulary, currentSlug(vocabulary, 'areas', slug));
}

/** The place type that a page naming `slug` has today, through a replacement if needed. */
export function currentPlaceType(
  vocabulary: Vocabulary,
  slug: string | undefined,
): PlaceType | undefined {
  return slug === undefined
    ? undefined
    : findPlaceType(vocabulary, currentSlug(vocabulary, 'types', slug));
}

/**
 * Every place type that a page has today, each once, the primary one first. Two types of a
 * page can lead to the same one, when one of them retired.
 */
export function currentPlaceTypes(vocabulary: Vocabulary, page: PlaceTypeFields): PlaceType[] {
  const types = placeTypeSlugs(page).map((slug) => currentPlaceType(vocabulary, slug));
  return [...new Set(types.filter((t) => t !== undefined))];
}

/**
 * The event categories that a page has today, each once, in the order of its source, so a new
 * order of the vocabulary changes no page.
 */
export function currentEventCategories(
  vocabulary: Vocabulary,
  slugs: readonly string[] = [],
): EventCategory[] {
  const current = slugs.map((slug) => {
    const shown = currentSlug(vocabulary, 'events', slug);
    return vocabulary.eventCategories.find((e) => e.slug === shown);
  });
  return [...new Set(current.filter((e) => e !== undefined))];
}

/**
 * The tags that readers see on a page that names these slugs: approved tags only, with each
 * alias as the tag it stands for, each once, sorted by name.
 */
export function currentTags(vocabulary: Vocabulary, slugs: readonly string[]): Tag[] {
  const current = new Set(slugs.map((slug) => currentSlug(vocabulary, 'tags', slug)));
  return vocabulary.tags.filter((tag) => current.has(tag.slug));
}

/** The name a tag gets when an author first types it: "school-lore" becomes "school lore". */
export function tagNameFromSlug(slug: string): string {
  return wordsFromSlug(slug);
}

/** Tags in the order of every list: by name, then by slug. */
export function sortTags<T extends Tag>(tags: readonly T[]): T[] {
  return [...tags].sort((a, b) => a.name.localeCompare(b.name, 'en') || (a.slug < b.slug ? -1 : 1));
}

/**
 * True if the vocabulary holds the entry, active or retired. A page source that names a
 * retired entry stays valid, because the author's text never changes.
 */
export function isKnownEntry(
  vocabulary: Vocabulary,
  kind: 'area' | 'place-type' | 'event-category',
  slug: string,
): boolean {
  const active = {
    area: vocabulary.areas,
    'place-type': vocabulary.placeTypes,
    'event-category': vocabulary.eventCategories,
  }[kind];
  return (
    active.some((e) => e.slug === slug) ||
    (vocabulary.retired ?? []).some((e) => e.kind === kind && e.slug === slug)
  );
}

/**
 * The slugs a page can name to count under the entry with this slug: its own slug, and the
 * slug of each retired entry that it replaces.
 */
export function slugsCountedUnder(
  vocabulary: Vocabulary,
  prefix: EntryPrefix,
  slug: string,
): string[] {
  const replaced = (vocabulary.retired ?? []).filter(
    (e) => prefixOf(e.kind) === prefix && e.replacement === slug,
  );
  return [slug, ...replaced.map((e) => e.slug)];
}

/** What a description page describes: an entry in use, of any kind. */
export type DescribedEntry =
  | { kind: 'area'; entry: Area }
  | { kind: 'group'; entry: PlaceTypeGroup }
  | { kind: 'place-type'; entry: PlaceType }
  | { kind: 'event-category'; entry: EventCategory }
  | { kind: 'tag'; entry: Tag };

/**
 * The active entry that a storage slug such as `areas/old-town` or `types/cafe` describes,
 * or undefined for an ordinary page slug or an unknown entry.
 */
export function describedEntry(
  vocabulary: Vocabulary,
  storageSlug: string,
): DescribedEntry | undefined {
  const parsed = parseEntrySlug(storageSlug);
  if (!parsed) return undefined;
  if (parsed.prefix === 'areas') {
    const entry = findArea(vocabulary, parsed.slug);
    return entry ? { kind: 'area', entry } : undefined;
  }
  if (parsed.prefix === 'events') {
    const entry = vocabulary.eventCategories.find((e) => e.slug === parsed.slug);
    return entry ? { kind: 'event-category', entry } : undefined;
  }
  if (parsed.prefix === 'tags') {
    const entry = vocabulary.tags.find((t) => t.slug === parsed.slug);
    return entry ? { kind: 'tag', entry } : undefined;
  }
  const placeType = findPlaceType(vocabulary, parsed.slug);
  if (placeType) return { kind: 'place-type', entry: placeType };
  const group = findGroup(vocabulary, parsed.slug);
  return group ? { kind: 'group', entry: group } : undefined;
}

/** The title that the description page of every active entry must have, by storage slug. */
export function descriptionTitles(vocabulary: Vocabulary): Map<string, string> {
  const { areas, groups, placeTypes, eventCategories, tags } = vocabulary;
  const titles = (prefix: EntryPrefix, entries: readonly TaxonomyEntry[]) =>
    entries.map((entry) => [descriptionSlug(prefix, entry.slug), entry.name] as const);
  return new Map([
    ...titles('areas', areas),
    ...titles('types', [...groups, ...placeTypes]),
    ...titles('events', eventCategories),
    ...titles('tags', tags),
  ]);
}

/** The storage slug of an entry's description page, for example `types/cafe`. */
export function descriptionSlug(prefix: EntryPrefix, slug: string): string {
  return `${prefix}/${slug}`;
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
