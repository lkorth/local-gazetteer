import type { TaxonomyEntry } from './config.js';
import { DEFAULT_VOCABULARY } from './default-vocabulary.js';
import type { SchemaPlaceType } from './schema-types.js';
import { isSchemaPlaceType } from './schema-types.js';
import { isValidSlug, slugify } from './slug.js';
import type { PlaceSymbol } from './symbols.js';
import { isPlaceSymbol } from './symbols.js';
import type { EntryKind, RetiredEntry, UnapprovedTag, Vocabulary } from './vocabulary.js';
import {
  MAX_ENTRY_NAME_LENGTH,
  describedEntry,
  descriptionSlug,
  findGroup,
  findRetired,
  kindName,
  prefixOf,
  sortTags,
} from './vocabulary.js';

/**
 * Changes to the vocabulary from the admin pages (decision 0010): the checks of a form, and
 * each change as a function from one vocabulary to the next. The server makes the same
 * change in D1. It compares the two vocabularies to decide which pages to render.
 */

/** One entry, of any kind. Only a place type has the optional fields, but a group can have a symbol. */
export interface EntryData extends TaxonomyEntry {
  kind: EntryKind;
  group?: string;
  terms?: readonly string[];
  schemaType?: SchemaPlaceType;
  symbol?: PlaceSymbol;
}

/** An entry's fields as text, as an HTML form sends them. */
export interface EntryForm {
  slug: string;
  name: string;
  plural: string;
  group: string;
  /** Search words, separated by commas or line breaks. */
  terms: string;
  /** A Schema.org type, or empty for a plain `Place`. */
  schemaType: string;
  /** A key of `PLACE_SYMBOLS`, or empty for a plain dot. */
  symbol: string;
}

export const EMPTY_ENTRY_FORM: EntryForm = {
  slug: '',
  name: '',
  plural: '',
  group: '',
  terms: '',
  schemaType: '',
  symbol: '',
};

export type EntryResult = { ok: true; entry: EntryData } | { ok: false; errors: string[] };

const MAX_TERMS = 50;

/**
 * Checks a form and turns it into an entry. `slug` is the entry that the form changes, or
 * null for a new entry, whose slug comes from the form or else from the name.
 */
export function entryFromForm(
  kind: EntryKind,
  form: EntryForm,
  vocabulary: Vocabulary,
  slug: string | null,
): EntryResult {
  const errors: string[] = [];
  const name = oneLine(form.name);
  // The listing of a tag uses the name itself.
  const plural = kind === 'tag' ? '' : oneLine(form.plural);
  if (!name) errors.push('the name is required');
  for (const [label, value] of [
    ['name', name],
    ['plural name', plural],
  ] as const)
    if (value.length > MAX_ENTRY_NAME_LENGTH)
      errors.push(`the ${label} must be ${MAX_ENTRY_NAME_LENGTH} characters or fewer`);

  const newSlug = slug ?? (form.slug.trim() || slugify(name));
  if (slug === null && name) errors.push(...slugProblems(kind, newSlug, vocabulary));

  // Two entries with one name look the same in every list. An entry that keeps its name can
  // still change, for example when a seed file made the two.
  const prefix = prefixOf(kind);
  const others =
    prefix === 'types'
      ? [...vocabulary.groups, ...vocabulary.placeTypes]
      : entriesOfKind(vocabulary, kind);
  const before = others.find((e) => e.slug === newSlug)?.name;
  if (name && name !== before) {
    const same = others.find((e) => e.slug !== newSlug && fold(e.name) === fold(name));
    if (same) errors.push(`"${same.name}" is already in use as a name: choose another`);
  }

  const entry: EntryData = { kind, slug: newSlug, name, ...(plural ? { plural } : {}) };
  if (kind === 'place-type') {
    if (!findGroup(vocabulary, form.group))
      errors.push(form.group ? 'the group is not in use: choose another' : 'choose a group');
    const terms = form.terms.split(/[,\r\n]+/).map((t) => oneLine(t).toLowerCase());
    entry.group = form.group;
    entry.terms = [...new Set(terms.filter(Boolean))];
    if (entry.terms.length > MAX_TERMS)
      errors.push(`a place type can have at most ${MAX_TERMS} search words`);
    if (entry.terms.some((t) => t.length > MAX_ENTRY_NAME_LENGTH))
      errors.push(`a search word must be ${MAX_ENTRY_NAME_LENGTH} characters or fewer`);
    if (isSchemaPlaceType(form.schemaType)) entry.schemaType = form.schemaType;
    else if (form.schemaType) errors.push('choose a type for search engines from the list');
  }
  if (prefix === 'types') {
    if (isPlaceSymbol(form.symbol)) entry.symbol = form.symbol;
    else if (form.symbol) errors.push('choose a symbol from the list');
  }
  return errors.length ? { ok: false, errors } : { ok: true, entry };
}

function slugProblems(kind: EntryKind, slug: string, vocabulary: Vocabulary): string[] {
  if (!isValidSlug(slug))
    return ['the address must be lowercase letters, digits and single hyphens, such as "old-town"'];
  const prefix = prefixOf(kind);
  const active = describedEntry(vocabulary, descriptionSlug(prefix, slug));
  if (active)
    return [
      `the address "${slug}" belongs to the ${kindName(active.kind)} "${active.entry.name}": choose another`,
    ];
  const unapproved = kind === 'tag' && findUnapproved(vocabulary, slug);
  if (unapproved)
    return [
      `the tag "${unapproved.name}" ${unapproved.status === 'proposed' ? 'waits for a decision' : 'was rejected'}: open it in the list of tags to approve it`,
    ];
  const retired = findRetired(vocabulary, prefix, slug);
  return retired
    ? [
        `the address "${slug}" belongs to "${retired.name}", which is no longer in use: choose another address, or use that entry again`,
      ]
    : [];
}

/** The form that shows an entry. */
export function formFromEntry(entry: EntryData | RetiredEntry): EntryForm {
  return {
    slug: entry.slug,
    name: entry.name,
    plural: entry.plural ?? '',
    group: entry.group ?? '',
    terms: (entry.terms ?? []).join(', '),
    schemaType: entry.schemaType ?? '',
    symbol: entry.symbol ?? '',
  };
}

function findUnapproved(vocabulary: Vocabulary, slug: string): UnapprovedTag | undefined {
  return vocabulary.unapprovedTags?.find((t) => t.slug === slug);
}

/** An entry from the database, with its status if it is not active. */
export interface FoundEntry {
  entry: EntryData;
  /** Set if the entry is not in use. */
  retired?: RetiredEntry;
  /** Set if the entry is a proposed or a rejected tag. */
  unapproved?: UnapprovedTag;
}

/** The entry with this slug under its prefix, whatever its status. */
export function findEntry(vocabulary: Vocabulary, storageSlug: string): FoundEntry | undefined {
  const described = describedEntry(vocabulary, storageSlug);
  if (described) return { entry: { ...described.entry, kind: described.kind } };
  const retired = (vocabulary.retired ?? []).find(
    (e) => descriptionSlug(prefixOf(e.kind), e.slug) === storageSlug,
  );
  if (retired) return { entry: retired, retired };
  const unapproved = vocabulary.unapprovedTags?.find(
    (t) => descriptionSlug('tags', t.slug) === storageSlug,
  );
  return (
    unapproved && {
      entry: { kind: 'tag', slug: unapproved.slug, name: unapproved.name },
      unapproved,
    }
  );
}

/** The active entries of a kind, in display order. */
export function entriesOfKind(vocabulary: Vocabulary, kind: EntryKind): readonly EntryData[] {
  const lists = {
    area: vocabulary.areas,
    group: vocabulary.groups,
    'place-type': vocabulary.placeTypes,
    'event-category': vocabulary.eventCategories,
    tag: vocabulary.tags,
  };
  return lists[kind].map((e) => ({ ...e, kind }));
}

/**
 * The vocabulary with a new or changed entry. A new entry goes last in its kind. So does an
 * entry that was retired: saving it puts it back in use. Saving a proposed or rejected tag
 * approves it. Tags always sort by name.
 */
export function withEntry(vocabulary: Vocabulary, entry: EntryData): Vocabulary {
  const list = entriesOfKind(vocabulary, entry.kind);
  const entries = list.some((e) => e.slug === entry.slug)
    ? list.map((e) => (e.slug === entry.slug ? entry : e))
    : [...list, entry];
  return rebuild(vocabulary, entry.kind, entries, {
    retired: (vocabulary.retired ?? []).filter((e) => !isSame(e, entry)),
    unapprovedTags: withoutUnapproved(vocabulary, entry),
  });
}

/**
 * The vocabulary with an entry retired, or with another replacement for an entry that is
 * retired already. Retired entries that named it as their replacement move to its own, so
 * a lookup always takes one step. A proposed or rejected tag with no replacement becomes, or
 * stays, a rejected one: nothing of it was ever in use.
 */
export function withRetired(
  vocabulary: Vocabulary,
  entry: EntryData,
  replacement: string | null,
): Vocabulary {
  const unapproved = entry.kind === 'tag' && findUnapproved(vocabulary, entry.slug);
  if (unapproved && replacement === null)
    return rebuild(vocabulary, 'tag', entriesOfKind(vocabulary, 'tag'), {
      unapprovedTags: (vocabulary.unapprovedTags ?? []).map((t) =>
        t === unapproved ? { ...t, status: 'rejected' as const } : t,
      ),
    });
  const retired = [
    ...(vocabulary.retired ?? [])
      .filter((e) => !isSame(e, entry))
      .map((e) => {
        if (e.kind !== entry.kind || e.replacement !== entry.slug) return e;
        return replacedBy(e, replacement);
      }),
    replacedBy(entry, replacement),
  ];
  const entries = entriesOfKind(vocabulary, entry.kind).filter((e) => e.slug !== entry.slug);
  return rebuild(vocabulary, entry.kind, entries, {
    retired,
    unapprovedTags: withoutUnapproved(vocabulary, entry),
  });
}

function withoutUnapproved(vocabulary: Vocabulary, entry: EntryData): readonly UnapprovedTag[] {
  const tags = vocabulary.unapprovedTags ?? [];
  return entry.kind === 'tag' ? tags.filter((t) => t.slug !== entry.slug) : tags;
}

function replacedBy(entry: RetiredEntry, replacement: string | null): RetiredEntry {
  const result = { ...entry };
  if (replacement === null) delete result.replacement;
  else result.replacement = replacement;
  return result;
}

/** Why an entry cannot retire with this replacement. Empty if it can. */
export function retireProblems(
  vocabulary: Vocabulary,
  entry: EntryData,
  replacement: string | null,
): string[] {
  const types = vocabulary.placeTypes.filter((t) => t.group === entry.slug);
  if (entry.kind === 'group' && types.length)
    return ['move or retire the place types of this group first'];
  if (replacement === null) return [];
  const known = entriesOfKind(vocabulary, entry.kind).some((e) => e.slug === replacement);
  return known && replacement !== entry.slug
    ? []
    : [`choose ${withArticle(kindName(entry.kind))} that is in use as the replacement`];
}

/**
 * The vocabulary with an entry one place up or down among its siblings: the entries of its
 * kind, or for a place type the types of its group. Null if it is at the end already, and
 * for a tag, because tags sort by name.
 */
export function withMoved(
  vocabulary: Vocabulary,
  entry: EntryData,
  direction: 'up' | 'down',
): Vocabulary | null {
  if (entry.kind === 'tag') return null;
  const entries = [...entriesOfKind(vocabulary, entry.kind)];
  const siblings = entries.filter((e) => e.group === entry.group);
  const at = siblings.findIndex((e) => e.slug === entry.slug);
  const other = at < 0 ? undefined : siblings[at + (direction === 'up' ? -1 : 1)];
  if (!other) return null;
  const from = entries.findIndex((e) => e.slug === entry.slug);
  const to = entries.findIndex((e) => e.slug === other.slug);
  [entries[from], entries[to]] = [other, entries[from] as EntryData];
  return rebuild(vocabulary, entry.kind, entries);
}

/**
 * The engine's default groups and place types whose slugs this vocabulary does not hold, in
 * use or retired. A later engine version can add defaults, and a seed can leave some out.
 */
export function missingDefaults(vocabulary: Vocabulary): Pick<Vocabulary, 'groups' | 'placeTypes'> {
  const isFree = (e: { slug: string }) =>
    findEntry(vocabulary, descriptionSlug('types', e.slug)) === undefined;
  const groups = DEFAULT_VOCABULARY.groups.filter(isFree);
  const placeTypes = DEFAULT_VOCABULARY.placeTypes
    .filter(isFree)
    .map((t) => {
      // The default's group can be retired here. Its replacement then takes the type.
      const group = findRetired(vocabulary, 'types', t.group)?.replacement;
      return group === undefined ? t : { ...t, group };
    })
    // With no replacement, the type has no group to go to.
    .filter((t) => findGroup(vocabulary, t.group) || groups.some((g) => g.slug === t.group));
  return { groups, placeTypes };
}

/** The missing defaults with these slugs, groups first, or the reasons they cannot be added. */
export function chosenDefaults(
  vocabulary: Vocabulary,
  slugs: ReadonlySet<string>,
): { ok: true; entries: EntryData[] } | { ok: false; errors: string[] } {
  const missing = missingDefaults(vocabulary);
  const groups = missing.groups.filter((g) => slugs.has(g.slug));
  const placeTypes = missing.placeTypes.filter((t) => slugs.has(t.slug));
  const entries: EntryData[] = [
    ...groups.map((g) => ({ ...g, kind: 'group' as const })),
    ...placeTypes.map((t) => ({ ...t, kind: 'place-type' as const })),
  ];
  const errors: string[] = [];
  let next = vocabulary;
  for (const entry of entries) {
    // The same checks as for an entry that an admin types.
    const checked = entryFromForm(entry.kind, formFromEntry(entry), next, null);
    if (checked.ok) next = withEntry(next, entry);
    else errors.push(...checked.errors.map((e) => `${entry.name}: ${defaultProblem(e)}`));
  }
  if (!entries.length) errors.push('choose at least one entry');
  return errors.length ? { ok: false, errors } : { ok: true, entries };
}

function defaultProblem(error: string): string {
  return error.startsWith('the group is not in use') ? 'add its group too' : error;
}

function rebuild(
  vocabulary: Vocabulary,
  kind: EntryKind,
  entries: readonly EntryData[],
  {
    retired = vocabulary.retired ?? [],
    unapprovedTags = vocabulary.unapprovedTags ?? [],
  }: { retired?: readonly RetiredEntry[]; unapprovedTags?: readonly UnapprovedTag[] } = {},
): Vocabulary {
  const plain = entries.map(({ slug, name, plural }) => ({
    slug,
    name,
    ...(plural === undefined ? {} : { plural }),
  }));
  const withSymbols = plain.map((e, i) => {
    const symbol = entries[i]?.symbol;
    return symbol === undefined ? e : { ...e, symbol };
  });
  return {
    areas: kind === 'area' ? plain : vocabulary.areas,
    groups: kind === 'group' ? withSymbols : vocabulary.groups,
    placeTypes:
      kind === 'place-type'
        ? withSymbols.map((e, i) => {
            const { group = '', terms = [], schemaType } = entries[i] ?? {};
            return { ...e, group, terms, ...(schemaType === undefined ? {} : { schemaType }) };
          })
        : vocabulary.placeTypes,
    eventCategories: kind === 'event-category' ? plain : vocabulary.eventCategories,
    tags: kind === 'tag' ? sortTags(plain) : vocabulary.tags,
    ...(retired.length ? { retired: sortRetired(retired) } : {}),
    ...(unapprovedTags.length ? { unapprovedTags } : {}),
  };
}

/** Retired entries have no display order of their own, so they sort by kind and slug. */
export function sortRetired(retired: readonly RetiredEntry[]): RetiredEntry[] {
  const key = (e: RetiredEntry) => `${e.kind}/${e.slug}`;
  return [...retired].sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

function isSame(a: { kind: EntryKind; slug: string }, b: { kind: EntryKind; slug: string }) {
  return a.kind === b.kind && a.slug === b.slug;
}

/** "tag" becomes "a tag", and "event category" becomes "an event category". */
export function withArticle(noun: string): string {
  return `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`;
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function fold(name: string): string {
  return name.toLowerCase();
}
