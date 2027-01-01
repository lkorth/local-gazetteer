import { fnv1a } from './hash.js';
import type { KINDS_WITH } from './page.js';
import { kindHas } from './page.js';
import type { PageFormFields } from './page-form.js';
import { EMPTY_PAGE_FORM, formFromSource, oneLine, tagsFromText } from './page-form.js';
import type { MergeChoice, TextConflict, TextMerge } from './text-merge.js';
import { conflictsOf, mergeText, textOf } from './text-merge.js';

/** The fields of a page that have one value. Some of them have several inputs in the form. */
const SINGLE = {
  title: ['title'],
  type: ['type'],
  placeType: ['placeType'],
  former: ['former'],
  area: ['area'],
  address: ['addressStreet', 'addressLocality', 'addressPostalCode'],
  location: ['lat', 'lng'],
  mainPhoto: ['mainPhoto', 'pastedMainPhoto'],
  summary: ['summary'],
} as const satisfies Readonly<Record<string, readonly (keyof PageFormFields)[]>>;

export type MergedField = keyof typeof SINGLE;

/** A field that both sides changed, each in another way. */
export interface FieldConflict {
  /** The same for the same values, like the one of a conflict in the text. */
  id: string;
  field: MergedField;
  /** The fields of the whole page as each side has them. */
  theirs: PageFormFields;
  mine: PageFormFields;
}

/** True for the id of a conflict, and false for anything else that a form can send in its place. */
export const isConflictId = (id: string): boolean => {
  const [name = '', rest = ''] = id.split('-', 2);
  const isHash = (text: string) => /^[0-9a-f]{8}$/.test(text);
  return (
    id.length === name.length + rest.length + 1 &&
    (Object.hasOwn(SINGLE, name) ? isHash(rest) : isHash(name) && /^[1-9]\d{0,4}$/.test(rest))
  );
};

/** The changes of two people to the same version of a page, in one version (decision 0035). */
export interface PageMerge {
  /** The fields, with my values where there is a conflict. The body isn't among them. */
  fields: Omit<PageFormFields, 'body'>;
  fieldConflicts: readonly FieldConflict[];
  text: TextMerge;
}

/**
 * Merges what two people made of the source `base`. Each field of the frontmatter is merged on its
 * own. Tags and the other lists are sets, where each side adds and removes. An empty base is
 * right for a page that both created. The site validates a page before it stores it, so this doesn't
 * look for frontmatter that it wouldn't take, such as unknown or repeated keys.
 */
export function mergePages(base: string, theirs: string, mine: string): PageMerge {
  const before = formFromSource(base);
  const [theirOwn, myOwn] = [formFromSource(theirs), formFromSource(mine)];
  const [their, my] = [
    withFieldsOfOtherKinds(theirOwn, before),
    withFieldsOfOtherKinds(myOwn, before),
  ];
  const sets = {
    tags: mergeSets(
      tagsFromText(before.tags),
      tagsFromText(their.tags),
      tagsFromText(my.tags),
    ).join(', '),
    otherPlaceTypes: mergeSets(before.otherPlaceTypes, their.otherPlaceTypes, my.otherPlaceTypes),
    eventCategories: mergeSets(before.eventCategories, their.eventCategories, my.eventCategories),
  };
  let fields: PageFormFields = { ...my, ...sets };
  const conflicts: MergedField[] = [];
  for (const field of Object.keys(SINGLE) as MergedField[]) {
    const [b, t, m] = [before, their, my].map((form) => valueOf(form, field));
    if (m === b) fields = { ...fields, ...inputsOf(their, field) };
    else if (t !== b && t !== m) conflicts.push(field);
  }
  // One side chose another kind of page, and the other one filled in a field that this kind doesn't
  // have. Together, the field would go away without a word.
  if (!conflicts.includes('type') && their.type !== my.type) {
    const other = fields.type === my.type ? their : my;
    if (fieldsWithoutKind(fields.type, filledIn(before, other)).length) conflicts.unshift('type');
  }
  // Without a question about the kind, the fields that it can't have are gone. With one, they stay until
  // there is an answer, so that the other kind still has them.
  if (!conflicts.includes('type'))
    fields = withLimited(fields, EMPTY_PAGE_FORM, fieldsWithoutKind(fields.type, fields));
  const { body, ...rest } = fields;
  return {
    fields: rest,
    fieldConflicts: conflicts.map((field) => ({
      id: `${field}-${fnv1a(JSON.stringify([before, their, my].map((f) => valueOf(f, field))))}`,
      field,
      theirs: theirOwn,
      mine: myOwn,
    })),
    text: mergeText(before.body, their.body, body),
  };
}

/** Everything that somebody has to decide, the fields first. */
export const mergeConflicts = ({
  fieldConflicts,
  text,
}: PageMerge): (FieldConflict | TextConflict)[] => [...fieldConflicts, ...conflictsOf(text)];

/** The merged page with the choices applied, or null if a conflict has no choice that fits it. */
export function mergedFields(
  { fields, fieldConflicts, text }: PageMerge,
  choices: Readonly<Record<string, MergeChoice>> = {},
): PageFormFields | null {
  const body = textOf(text, choices);
  if (body === null) return null;
  let merged: PageFormFields = { ...fields, body };
  for (const { id, field, theirs, mine } of fieldConflicts) {
    const choice = choices[id];
    if (choice !== 'theirs' && choice !== 'mine') return null;
    merged = { ...merged, ...inputsOf(choice === 'theirs' ? theirs : mine, field) };
  }
  return merged;
}

/** What only some kinds of page have, and what the form calls it. */
const LIMITED: Readonly<Record<keyof typeof KINDS_WITH, readonly (keyof PageFormFields)[]>> = {
  place_type: SINGLE.placeType,
  other_place_types: ['otherPlaceTypes'],
  former: SINGLE.former,
  address: SINGLE.address,
  event_categories: ['eventCategories'],
};

/** The fields that have a value in `form` although a page of this kind can't have them. */
export function fieldsWithoutKind(type: string, form: Omit<PageFormFields, 'body'>): LimitedKey[] {
  return LIMITED_KEYS.filter(
    (key) =>
      !kindHas(type, key) &&
      LIMITED[key].some((name) => {
        const value = form[name as keyof typeof form];
        return typeof value === 'string' ? value.trim() : value.length;
      }),
  );
}

type LimitedKey = keyof typeof KINDS_WITH;
const LIMITED_KEYS = Object.keys(LIMITED) as LimitedKey[];

/** `form` with the values of `from` in the fields for `keys`. */
const withLimited = (form: PageFormFields, from: PageFormFields, keys: readonly LimitedKey[]) => ({
  ...form,
  ...Object.fromEntries(keys.flatMap((key) => LIMITED[key]).map((name) => [name, from[name]])),
});

/**
 * Someone who chooses another kind of page loses the fields that it can't have. They didn't empty them,
 * so this fills in what the base has. If the page keeps its kind after all, nothing is missing.
 */
const withFieldsOfOtherKinds = (form: PageFormFields, base: PageFormFields): PageFormFields =>
  withLimited(
    form,
    base,
    LIMITED_KEYS.filter((key) => !kindHas(form.type, key)),
  );

/** `form` with only those values in the fields of some kinds that weren't in the base. */
function filledIn(base: PageFormFields, form: PageFormFields): PageFormFields {
  const added = (name: 'otherPlaceTypes' | 'eventCategories') =>
    form[name].filter((slug) => !base[name].includes(slug));
  const unchanged = (['placeType', 'former', 'address'] as const).filter(
    (field) => valueOf(form, field) === valueOf(base, field),
  );
  return {
    ...form,
    ...Object.assign({}, ...unchanged.map((field) => inputsOf(EMPTY_PAGE_FORM, field))),
    otherPlaceTypes: added('otherPlaceTypes'),
    eventCategories: added('eventCategories'),
  };
}

/** Takes what one side added, and leaves out what one side removed. */
function mergeSets(base: readonly string[], theirs: readonly string[], mine: readonly string[]) {
  if (sameSet(mine, base) || sameSet(mine, theirs)) return [...theirs];
  if (sameSet(theirs, base)) return [...mine];
  const [before, their, my] = [base, theirs, mine].map((list) => new Set(list)) as [
    Set<string>,
    Set<string>,
    Set<string>,
  ];
  const isKept = (one: string) => (before.has(one) ? their.has(one) && my.has(one) : true);
  return [...new Set([...theirs, ...mine])].filter(isKept).sort();
}

const sameSet = (a: readonly string[], b: readonly string[]) =>
  new Set([...a, ...b]).size === new Set(a).size && new Set(a).size === new Set(b).size;

const inputsOf = (form: PageFormFields, field: MergedField): Partial<PageFormFields> =>
  Object.fromEntries(SINGLE[field].map((name) => [name, form[name]]));

const valueOf = (form: PageFormFields, field: MergedField): string =>
  JSON.stringify(SINGLE[field].map((name) => oneLine(form[name])));
