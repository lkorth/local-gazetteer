import { parse as parseYaml } from 'yaml';
import { sameAddress } from './address.js';
import type { GazetteerConfig } from './config.js';
import {
  formatPageSource,
  sourceLengthProblem,
  splitFrontmatter,
  stripLeadingBlankLines,
  validateFrontmatter,
} from './frontmatter.js';
import type { PageFrontmatter } from './page.js';
import { kindHas, placeTypeSlugs } from './page.js';
import { photoIdFromText } from './photo-text.js';
import { photoIdInPath, photoPath } from './photos.js';
import type { Vocabulary } from './vocabulary.js';

/**
 * The editor shows the frontmatter as form fields, not as YAML. These functions convert a
 * page source to field values and back. Every value is text, as an HTML form sends it.
 */
export interface PageFormFields {
  title: string;
  type: string;
  placeType: string;
  /** One value for each choice in the form. Empty values do not count. */
  otherPlaceTypes: readonly string[];
  /** One value for each choice in the form, like `otherPlaceTypes`. */
  eventCategories: readonly string[];
  /**
   * `true` for a place that has closed or is gone and an event series that has ended, or empty, as
   * a checkbox sends it.
   */
  former: string;
  area: string;
  addressStreet: string;
  addressLocality: string;
  addressPostalCode: string;
  lat: string;
  lng: string;
  /** Tags separated by commas or spaces. */
  tags: string;
  /** The address of the main photo that is chosen, or empty. */
  mainPhoto: string;
  /**
   * Any text that names another main photo, such as the line for a page. It wins over the choice.
   * The two stay apart, so an author who empties the field is back at the choice.
   */
  pastedMainPhoto: string;
  summary: string;
  /** The Markdown body. */
  body: string;
}

export const EMPTY_PAGE_FORM: PageFormFields = {
  title: '',
  type: '',
  placeType: '',
  otherPlaceTypes: [],
  eventCategories: [],
  former: '',
  area: '',
  addressStreet: '',
  addressLocality: '',
  addressPostalCode: '',
  lat: '',
  lng: '',
  tags: '',
  mainPhoto: '',
  pastedMainPhoto: '',
  summary: '',
  body: '',
};

/**
 * Field values for a stored source. Tolerant: a source whose frontmatter no longer
 * validates still fills every field it can, so the editor can fix it.
 */
export function formFromSource(source: string): PageFormFields {
  const parts = splitFrontmatter(source);
  if (!parts) return { ...EMPTY_PAGE_FORM, body: source };
  const data = readYaml(parts.yaml);
  const raw = isRecord(data) ? data : {};
  const location = isRecord(raw.location) ? raw.location : {};
  const address = isRecord(raw.address) ? raw.address : {};
  const mainPhoto = text(raw.main_photo);
  const isAddress = photoIdInPath(mainPhoto) !== null;
  return {
    title: text(raw.title),
    type: text(raw.type),
    placeType: text(raw.place_type),
    otherPlaceTypes: textList(raw.other_place_types),
    eventCategories: textList(raw.event_categories),
    former: raw.former === true ? 'true' : '',
    area: text(raw.area),
    addressStreet: text(address.street),
    addressLocality: text(address.locality),
    addressPostalCode: text(address.postal_code),
    lat: text(location.lat),
    lng: text(location.lng),
    tags: Array.isArray(raw.tags) ? raw.tags.map(text).join(', ') : text(raw.tags),
    mainPhoto: isAddress ? mainPhoto : '',
    pastedMainPhoto: isAddress ? '' : mainPhoto,
    summary: text(raw.summary),
    body: parts.body,
  };
}

/** The id of the main photo that a source names, also if its frontmatter no longer validates. */
export function mainPhotoOf(source: string): string | null {
  return photoIdInPath(formFromSource(source).mainPhoto);
}

/** The tags in the text of the form field, in lower case. */
export function tagsFromText(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);
}

export type FormSourceResult = { ok: true; source: string } | { ok: false; errors: string[] };

/**
 * Builds a page source from field values and validates its frontmatter.
 *
 * The editor hides the fields that the chosen kind of page cannot have, and a hidden field can
 * still hold a value. Those values are ignored here (decision 0020). A source that comes in any
 * other way must not have them.
 *
 * If the frontmatter means the same as the frontmatter of `previousSource`, the previous
 * YAML is kept as the author wrote it, so an edit to the text changes only the text.
 * Otherwise the frontmatter is written in the engine's standard form.
 */
export function sourceFromForm(
  fields: PageFormFields,
  previousSource: string | null,
  config: GazetteerConfig,
  vocabulary: Vocabulary,
): FormSourceResult {
  const type = fields.type.trim();
  const data: Record<string, unknown> = { title: fields.title.trim(), type };
  const errors: string[] = [];
  if (kindHas(type, 'place_type') && fields.placeType.trim())
    data.place_type = fields.placeType.trim();
  const otherPlaceTypes = fields.otherPlaceTypes.map((slug) => slug.trim()).filter(Boolean);
  if (kindHas(type, 'other_place_types') && otherPlaceTypes.length)
    data.other_place_types = otherPlaceTypes;
  const eventCategories = fields.eventCategories.map((slug) => slug.trim()).filter(Boolean);
  if (kindHas(type, 'event_categories') && eventCategories.length)
    data.event_categories = eventCategories;
  if (kindHas(type, 'former') && fields.former === 'true') data.former = true;
  if (fields.area.trim()) data.area = fields.area.trim();
  const address = Object.entries({
    street: fields.addressStreet.trim(),
    locality: fields.addressLocality.trim(),
    postal_code: fields.addressPostalCode.trim(),
  }).filter(([, part]) => part);
  if (kindHas(type, 'address') && address.length) data.address = Object.fromEntries(address);
  const lat = fields.lat.trim();
  const lng = fields.lng.trim();
  if (lat || lng) {
    const point = { lat: Number(lat), lng: Number(lng) };
    if (!lat || !lng || !Number.isFinite(point.lat) || !Number.isFinite(point.lng))
      errors.push('location needs both a latitude and a longitude, as numbers');
    else data.location = point;
  }
  const tags = tagsFromText(fields.tags);
  if (tags.length) data.tags = tags;
  const mainPhoto = fields.pastedMainPhoto.trim() || fields.mainPhoto.trim();
  if (mainPhoto) {
    const id = photoIdFromText(mainPhoto);
    // The validation refuses a text that names no photo.
    data.main_photo = id === null ? mainPhoto : photoPath(id);
  }
  // The summary is one line. A text area sends its line breaks as CRLF, so join them.
  const summary = oneLine(fields.summary);
  if (summary) data.summary = summary;

  const validated = validateFrontmatter(data, config, vocabulary);
  if (!validated.ok) errors.push(...validated.errors);
  if (!validated.ok || errors.length) return { ok: false, errors };

  const body = normalizeNewlines(fields.body);
  const previous =
    previousSource === null ? null : keptFrontmatter(previousSource, config, vocabulary);
  const source =
    previous && sameFrontmatter(previous.frontmatter, validated.value)
      ? `---\n${previous.yaml}\n---\n\n${stripLeadingBlankLines(body)}`
      : formatPageSource(validated.value, body);
  const tooLong = sourceLengthProblem(source);
  if (tooLong !== null) return { ok: false, errors: [tooLong] };
  return { ok: true, source };
}

/** The text on one line, without empty lines and spaces around the others. */
export const oneLine = (value: string): string =>
  value
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ');

/** Text from a form uses CRLF line ends. Sources use LF. */
export function normalizeNewlines(value: string): string {
  return value.replace(/\r\n?/g, '\n');
}

function keptFrontmatter(
  source: string,
  config: GazetteerConfig,
  vocabulary: Vocabulary,
): { yaml: string; frontmatter: PageFrontmatter } | null {
  const parts = splitFrontmatter(source);
  if (!parts) return null;
  const validated = validateFrontmatter(readYaml(parts.yaml), config, vocabulary);
  return validated.ok ? { yaml: parts.yaml.trimEnd(), frontmatter: validated.value } : null;
}

function sameFrontmatter(a: PageFrontmatter, b: PageFrontmatter): boolean {
  return (
    a.title === b.title &&
    a.type === b.type &&
    placeTypeSlugs(a).join(' ') === placeTypeSlugs(b).join(' ') &&
    (a.eventCategories ?? []).join(' ') === (b.eventCategories ?? []).join(' ') &&
    a.former === b.former &&
    a.area === b.area &&
    a.mainPhoto === b.mainPhoto &&
    a.summary === b.summary &&
    a.location?.lat === b.location?.lat &&
    a.location?.lng === b.location?.lng &&
    sameAddress(a.address, b.address) &&
    a.tags.join(' ') === b.tags.join(' ')
  );
}

/** The YAML's value, or null if it does not parse. Aliases are refused, as in page sources. */
function readYaml(yaml: string): unknown {
  try {
    return parseYaml(yaml, { schema: 'core', maxAliasCount: 0 });
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(text).filter(Boolean) : [];
}

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}
