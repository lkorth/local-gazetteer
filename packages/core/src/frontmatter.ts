import {
  isMap,
  parse as parseYaml,
  parseDocument,
  stringify as stringifyYaml,
  YAMLParseError,
} from 'yaml';
import { parseAddress } from './address.js';
import type { GazetteerConfig } from './config.js';
import { isInsideBounds, isValidLatLng } from './config.js';
import type { PageFrontmatter } from './page.js';
import {
  isPageType,
  kindHas,
  MAX_EVENT_CATEGORIES,
  MAX_OTHER_PLACE_TYPES,
  PAGE_TYPES,
} from './page.js';
import { photoIdInPath, photoPath } from './photos.js';
import { isValidSlug } from './slug.js';
import type { Vocabulary } from './vocabulary.js';
import { isKnownEntry } from './vocabulary.js';

const FENCE = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
export const MAX_TITLE_LENGTH = 200;

/**
 * An emoji with its variants and the emoji joined to it, or a character that nobody sees: a space
 * without width, a mark that turns the direction of the text, or a filler.
 */
const EMOJI_OR_INVISIBLE =
  /(\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\uFE0E|\uFE0F|\u200D(?=\p{Extended_Pictographic}))*)|\p{Default_Ignorable_Code_Point}/gu;

/**
 * The title that an address suggests for a new page, such as `/edit?title=Elm+Park`. Anyone can
 * write such a link, so it becomes one line of a length that a title can have, without invisible
 * characters.
 */
export function suggestedTitle(value: string | null | undefined): string {
  return (
    (value ?? '')
      .replace(EMOJI_OR_INVISIBLE, '$1')
      // U+2800 is a Braille cell without dots, which looks like a space.
      .replace(/[\s\p{Cc}\u2800]+/gu, ' ')
      .trim()
      .slice(0, MAX_TITLE_LENGTH)
      // The limit can cut an emoji in half, or two joined ones apart.
      .replace(/\p{Cs}/gu, '')
      .replace(/\u200D$/, '')
      .trim()
  );
}

const MAX_SUMMARY_LENGTH = 300;
const MAX_TAGS = 30;
/**
 * Longest page source, in bytes of UTF-8.
 *
 * D1 refuses an SQL statement over 100,000 bytes, and an export of the database has one INSERT for
 * each row. A longer row can be stored, but the export can't be loaded again. The export writes each
 * quote and each line end as two bytes, so the source takes up to 80,000. That leaves 20,000 for the
 * other columns of `revisions`, and for the names in `search_documents`, which has the text too.
 * `statement-length.test.ts` in the server builds the longest rows.
 */
export const MAX_SOURCE_BYTES = 40_000;

/** What to tell the author of a source that is too long, or null if it fits. */
export function sourceLengthProblem(source: string): string | null {
  const bytes = new TextEncoder().encode(source).length;
  if (bytes <= MAX_SOURCE_BYTES) return null;
  // People count characters, and some take more than one byte, so this is exact only for plain
  // English text.
  const over = Math.ceil(((bytes - MAX_SOURCE_BYTES) * source.length) / bytes);
  const characters = over === 1 ? '1 character' : `${over.toLocaleString('en-US')} characters`;
  return `The page is too long by about ${characters}. Shorten it, or split it into two pages.`;
}

export interface ParsedDocument {
  frontmatter: PageFrontmatter;
  body: string;
}

export type ParseResult = { ok: true; value: ParsedDocument } | { ok: false; errors: string[] };

/** Frontmatter keys the engine understands. Any other key is refused, to catch typos. */
export const FRONTMATTER_KEYS: ReadonlySet<string> = new Set([
  'title',
  'type',
  'place_type',
  'other_place_types',
  'event_categories',
  'former',
  'location',
  'address',
  'area',
  'tags',
  'main_photo',
  'summary',
]);

/**
 * Splits a source into its raw YAML block and Markdown body, without validating anything.
 * Returns null if the source does not start with a frontmatter block.
 */
export function splitFrontmatter(source: string): { yaml: string; body: string } | null {
  const match = FENCE.exec(source);
  if (!match) return null;
  return {
    yaml: match[1] ?? '',
    body: stripLeadingBlankLines(source.slice(match[0].length)),
  };
}

/**
 * Splits a page source into frontmatter and Markdown body, then validates the frontmatter
 * against the instance configuration (map bounds) and the vocabulary (areas, place
 * types and event categories, in use or retired).
 */
export function parsePageSource(
  source: string,
  config: GazetteerConfig,
  vocabulary: Vocabulary,
): ParseResult {
  const tooLong = sourceLengthProblem(source);
  if (tooLong !== null) return { ok: false, errors: [tooLong] };
  const parts = splitFrontmatter(source);
  if (!parts)
    return {
      ok: false,
      errors: ['The page must start with a frontmatter block between --- lines'],
    };

  let data: unknown;
  try {
    data = parseYaml(parts.yaml, { schema: 'core', maxAliasCount: 0 });
  } catch (error) {
    const message = error instanceof YAMLParseError ? error.message : String(error);
    return { ok: false, errors: [`Frontmatter is not valid YAML: ${message}`] };
  }

  const result = validateFrontmatter(data, config, vocabulary);
  if (!result.ok) return result;
  return { ok: true, value: { frontmatter: result.value, body: parts.body } };
}

export function validateFrontmatter(
  data: unknown,
  config: GazetteerConfig,
  vocabulary: Vocabulary,
): { ok: true; value: PageFrontmatter } | { ok: false; errors: string[] } {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { ok: false, errors: ['Frontmatter must be a set of key: value pairs'] };
  }
  const raw = data as Record<string, unknown>;
  const errors: string[] = [];

  for (const key of Object.keys(raw)) {
    if (!FRONTMATTER_KEYS.has(key)) errors.push(`unknown frontmatter key "${key}"`);
  }

  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title) errors.push('title is required');
  else if (title.length > MAX_TITLE_LENGTH)
    errors.push(`title must be ${MAX_TITLE_LENGTH} characters or fewer`);

  if (!isPageType(raw.type)) errors.push(`type must be one of: ${PAGE_TYPES.join(', ')}`);

  const value: PageFrontmatter = {
    title,
    type: isPageType(raw.type) ? raw.type : 'topic',
    tags: [],
  };

  if (raw.place_type !== undefined) {
    if (!kindHas(value.type, 'place_type'))
      errors.push('place_type is only allowed on place pages');
    else if (
      typeof raw.place_type !== 'string' ||
      !isKnownEntry(vocabulary, 'place-type', raw.place_type)
    ) {
      errors.push(`place_type "${String(raw.place_type)}" is not in this site's place types`);
    } else value.placeType = raw.place_type;
  }

  if (raw.other_place_types !== undefined) {
    const others = otherPlaceTypes(raw, value.type, vocabulary);
    errors.push(...others.errors);
    if (others.slugs.length) value.otherPlaceTypes = others.slugs;
  }

  if (raw.event_categories !== undefined) {
    const categories = eventCategories(raw.event_categories, value.type, vocabulary);
    errors.push(...categories.errors);
    if (categories.slugs.length) value.eventCategories = categories.slugs;
  }

  // `false` says what a page without the key says, so it is left out.
  if (raw.former !== undefined && raw.former !== false) {
    if (raw.former !== true) errors.push('former must be true or false');
    else if (!kindHas(value.type, 'former'))
      errors.push('former is only allowed on place and event-series pages');
    else value.former = true;
  }

  if (raw.location !== undefined) {
    const loc = raw.location as Record<string, unknown> | null;
    const isPoint =
      typeof loc === 'object' &&
      loc !== null &&
      !Array.isArray(loc) &&
      typeof loc.lat === 'number' &&
      typeof loc.lng === 'number';
    const point = isPoint
      ? { lat: loc.lat as number, lng: loc.lng as number }
      : { lat: NaN, lng: NaN };
    if (!isPoint || !isValidLatLng(point)) {
      errors.push('location must have numeric lat and lng');
    } else if (!isInsideBounds(point, config.map.bounds)) {
      errors.push("location is outside this site's map bounds");
    } else value.location = point;
  }

  if (raw.address !== undefined) {
    if (!kindHas(value.type, 'address')) errors.push('address is only allowed on place pages');
    else {
      const { address, errors: problems } = parseAddress(raw.address);
      errors.push(...problems);
      if (address) value.address = address;
    }
  }

  if (raw.area !== undefined) {
    if (value.type === 'description') errors.push('a description page cannot belong to an area');
    else if (typeof raw.area !== 'string' || !isKnownEntry(vocabulary, 'area', raw.area)) {
      errors.push(`area "${String(raw.area)}" is not in this site's areas`);
    } else value.area = raw.area;
  }

  if (raw.tags !== undefined) {
    if (
      !Array.isArray(raw.tags) ||
      raw.tags.some((t) => typeof t !== 'string' || !isValidSlug(t))
    ) {
      errors.push('tags must be a list of lowercase slugs');
    } else if (raw.tags.length > MAX_TAGS) {
      errors.push(`a page can have at most ${MAX_TAGS} tags`);
    } else value.tags = [...new Set(raw.tags as string[])].sort();
  }

  if (raw.main_photo !== undefined) {
    const id = typeof raw.main_photo === 'string' ? photoIdInPath(raw.main_photo) : null;
    if (id) value.mainPhoto = id;
    else errors.push('main_photo must be /media/ and the id of a photo');
  }

  if (raw.summary !== undefined) {
    if (typeof raw.summary !== 'string' || raw.summary.length > MAX_SUMMARY_LENGTH) {
      errors.push(`summary must be text of ${MAX_SUMMARY_LENGTH} characters or fewer`);
    } else if (raw.summary.trim()) value.summary = raw.summary.trim();
  }

  return errors.length ? { ok: false, errors } : { ok: true, value };
}

/** Reads `other_place_types`. A repeated type, or the primary one again, counts once. */
function otherPlaceTypes(
  raw: Record<string, unknown>,
  type: string,
  vocabulary: Vocabulary,
): { slugs: string[]; errors: string[] } {
  const list = raw.other_place_types;
  const problem = (error: string) => ({ slugs: [], errors: [error] });
  if (!Array.isArray(list) || !list.every((slug) => typeof slug === 'string'))
    return problem('other_place_types must be a list of place types');
  if (list.length === 0) return { slugs: [], errors: [] };
  if (!kindHas(type, 'other_place_types'))
    return problem('other_place_types is only allowed on place pages');
  if (raw.place_type === undefined) return problem('other_place_types needs a place_type');
  const slugs = [...new Set(list)].filter((slug) => slug !== raw.place_type).sort();
  if (slugs.length > MAX_OTHER_PLACE_TYPES)
    return problem(`a place can have at most ${MAX_OTHER_PLACE_TYPES} other place types`);
  const unknown = slugs.filter((slug) => !isKnownEntry(vocabulary, 'place-type', slug));
  return {
    slugs,
    errors: unknown.map((slug) => `other_place_types "${slug}" is not in this site's place types`),
  };
}

/** Reads `event_categories`. A repeated category counts once. */
function eventCategories(
  list: unknown,
  type: string,
  vocabulary: Vocabulary,
): { slugs: string[]; errors: string[] } {
  const problem = (error: string) => ({ slugs: [], errors: [error] });
  if (!Array.isArray(list) || !list.every((slug) => typeof slug === 'string'))
    return problem('event_categories must be a list of event categories');
  if (list.length === 0) return { slugs: [], errors: [] };
  if (!kindHas(type, 'event_categories'))
    return problem('event_categories is only allowed on event pages');
  const slugs = [...new Set(list)].sort();
  if (slugs.length > MAX_EVENT_CATEGORIES)
    return problem(`an event can have at most ${MAX_EVENT_CATEGORIES} event categories`);
  const unknown = slugs.filter((slug) => !isKnownEntry(vocabulary, 'event-category', slug));
  return {
    slugs,
    errors: unknown.map(
      (slug) => `event_categories "${slug}" is not in this site's event categories`,
    ),
  };
}

/**
 * Returns the source with only its frontmatter title changed, keeping every other line as
 * the author wrote it. Returns null if the source has no frontmatter that can be read.
 */
export function replaceTitle(source: string, title: string): string | null {
  const parts = splitFrontmatter(source);
  if (!parts) return null;
  const document = parseDocument(parts.yaml, { schema: 'core' });
  if (document.errors.length || !isMap(document.contents)) return null;
  document.set('title', title);
  return `---\n${document.toString().trimEnd()}\n---\n\n${parts.body}`;
}

/** Writes frontmatter and body back to a page source. Used by Git export and the seed tools. */
export function formatPageSource(frontmatter: PageFrontmatter, body: string): string {
  const data: Record<string, unknown> = { title: frontmatter.title, type: frontmatter.type };
  if (frontmatter.placeType) data.place_type = frontmatter.placeType;
  if (frontmatter.otherPlaceTypes?.length) data.other_place_types = frontmatter.otherPlaceTypes;
  if (frontmatter.eventCategories?.length) data.event_categories = frontmatter.eventCategories;
  if (frontmatter.former) data.former = true;
  if (frontmatter.location) data.location = frontmatter.location;
  if (frontmatter.address) {
    const { street, locality, postalCode } = frontmatter.address;
    data.address = {
      street,
      ...(locality ? { locality } : {}),
      ...(postalCode ? { postal_code: postalCode } : {}),
    };
  }
  if (frontmatter.area) data.area = frontmatter.area;
  if (frontmatter.tags.length) data.tags = frontmatter.tags;
  if (frontmatter.mainPhoto) data.main_photo = photoPath(frontmatter.mainPhoto);
  if (frontmatter.summary) data.summary = frontmatter.summary;
  return `---\n${stringifyYaml(data, { flowCollectionPadding: false }).trimEnd()}\n---\n\n${stripLeadingBlankLines(body)}`;
}

/**
 * Removes the blank lines at the start of a body. Not `trimStart()`: spaces at the start of
 * the first line can matter, for example in an indented code block.
 */
export function stripLeadingBlankLines(body: string): string {
  return body.replace(/^(?:[ \t]*\r?\n)+/, '');
}
