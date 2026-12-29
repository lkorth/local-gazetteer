import type { GazetteerConfig, PageFormFields } from '@local-gazetteer/core';
import { PAGE_TYPES, isValidLatLng } from '@local-gazetteer/core';
import type { Problem } from './app-layout.js';
import { tieProblems } from './app-layout.js';
import { PAGE_TYPE_LABELS } from './page-types.js';

/** The labels of the editor's fields. The problems that the editor lists use the same ones. */
export function editorLabels({ labels }: GazetteerConfig) {
  return {
    title: 'Title',
    type: 'Kind of page',
    placeType: 'Place type',
    otherPlaceTypes: 'Also listed as',
    eventCategories: 'Event categories',
    former: 'This place has closed or is gone',
    ended: 'This event no longer takes place',
    area: labels.area,
    street: 'Street address',
    addressLocality: labels.addressLocality ?? 'Locality',
    postalCode: labels.postalCode ?? 'Postal code',
    lat: 'Latitude',
    lng: 'Longitude',
    tags: 'Tags',
    mainPhoto: 'Main photo',
    summary: 'Summary',
    body: 'Text',
    editSummary: 'Describe your change',
  } as const;
}

/** The fixed words of the messages from core and from the publish, by the id of the field. */
const RULES: Readonly<Record<string, RegExp>> = {
  'f-title': /^title |^the title of this page /,
  'f-type': /^type |, so its type must be description$/,
  'f-place-type': /^place_type /,
  'f-other-place-type-1': /^other_place_types |^a place can have at most /,
  'f-event-category-1': /^event_categories |^an event can have at most /,
  'f-former': /^former /,
  'f-area': /^area |^a description page cannot belong to an area$/,
  'f-address-street': /^address (?!locality |postal_code )/,
  'f-address-locality': /^address locality /,
  'f-address-postal-code': /^address postal_code /,
  'f-lat': /^location /,
  'f-lng': /^location /,
  'f-tags': /^tags |^a page can have at most /,
  'f-main-photo': /^main_photo /,
  'f-summary': /^summary /,
  'f-body': /^The page is too long/,
  'f-edit-summary': /^The description of your change /,
};

/** The problems of the editor's form, each with its field and in the words of the form. */
export function editorProblems(
  config: GazetteerConfig,
  errors: readonly string[],
  fields: Pick<PageFormFields, 'lat' | 'lng'>,
): Problem[] {
  const texts = problemTexts(config, errors);
  return tieProblems(errors, RULES).map((problem, i) => ({
    text: texts[i] ?? problem.text,
    // The list links to the first field, so the one to correct comes first. If each number is
    // fine and the point is off the map, either one can be wrong.
    fields:
      problem.fields[0] === 'f-lat' && isCoordinate('lat', fields) && !isCoordinate('lng', fields)
        ? [...problem.fields].reverse()
        : problem.fields,
  }));
}

function isCoordinate(axis: 'lat' | 'lng', fields: Pick<PageFormFields, 'lat' | 'lng'>): boolean {
  const text = fields[axis];
  return text.trim() !== '' && isValidLatLng({ lat: 0, lng: 0, [axis]: Number(text) });
}

/**
 * Problems with the source of a page, in the words of the editor. Core names the keys of the
 * frontmatter, which is right for the API and the seed tools, but people see a form. A message
 * that names no key stays as it is.
 */
export function problemTexts(config: GazetteerConfig, errors: readonly string[]): string[] {
  const labels = editorLabels(config);
  const name = (key: keyof typeof labels) => `“${labels[key]}”`;
  const kinds = (...types: (keyof typeof PAGE_TYPE_LABELS)[]) =>
    types.map((type) => `“${PAGE_TYPE_LABELS[type]}”`).join(' or ');
  const offered = PAGE_TYPES.filter((type) => type !== 'description');

  // The form leaves out what the chosen kind of page cannot have, so the messages about that come
  // only from a source that nobody filled in as a form, such as an old version to restore.
  // The first rule that fits wins. A function gets what the message quotes. No text here is a
  // pattern for `replace`, because a label of the instance can hold a `$`.
  const rules: [RegExp, string | ((quoted: string) => string)][] = [
    [/^title /, `${name('title')} `],
    [/ names no area, group, .*/, ' doesn’t match anything on this site that a page can describe'],
    [
      /^type must be one of: .*/,
      `${name('type')} must be one of: ${offered.map((type) => PAGE_TYPE_LABELS[type]).join(', ')}`,
    ],
    [
      /^type description is only for .*/,
      `${name('type')} can be ${kinds('description')} only on the page that describes one of the site’s listings`,
    ],
    [
      /^".*" is a description page, so its type must be description$/s,
      `This is a description page, so ${name('type')} must be ${kinds('description')}`,
    ],
    [
      /^place_type is only allowed on place pages$/,
      `${name('placeType')} is only for ${kinds('place')} pages`,
    ],
    [/^place_type (".*") is /s, (quoted) => `${name('placeType')} has ${quoted}, which is `],
    [
      /^other_place_types is only allowed on place pages$/,
      `${name('otherPlaceTypes')} is only for ${kinds('place')} pages`,
    ],
    [
      /^other_place_types needs a place_type$/,
      `${name('otherPlaceTypes')} needs a ${name('placeType')}`,
    ],
    [
      /^other_place_types (".*") is /s,
      (quoted) => `${name('otherPlaceTypes')} has ${quoted}, which is `,
    ],
    [/^other_place_types /, `${name('otherPlaceTypes')} `],
    [
      /^event_categories is only allowed on event pages$/,
      `${name('eventCategories')} is only for ${kinds('event', 'event-series')} pages`,
    ],
    [
      /^event_categories (".*") is /s,
      (quoted) => `${name('eventCategories')} has ${quoted}, which is `,
    ],
    [/^event_categories /, `${name('eventCategories')} `],
    [
      /^former is only allowed on place and event-series pages$/,
      `${name('former')} is only for ${kinds('place')} pages, and ${name('ended')} only for ${kinds('event-series')} pages`,
    ],
    [/^former /, `${name('former')} or ${name('ended')} `],
    [
      /^area (".*") is not in this site's areas$/s,
      (quoted) => `${name('area')} has ${quoted}, which this site doesn’t have`,
    ],
    [
      /^a description page cannot belong to an area$/,
      `A description page can’t have a value in ${name('area')}`,
    ],
    [/^address is only allowed on place pages$/, `An address is only for ${kinds('place')} pages`],
    [
      /^address (?:needs a street$|must have a street, .*)/,
      `An address needs ${name('street')}, not only ${name('addressLocality')} or ${name('postalCode')}`,
    ],
    [/^address street /, `${name('street')} `],
    [/^address locality /, `${name('addressLocality')} `],
    [/^address postal_code /, `${name('postalCode')} `],
    [
      /^location needs both a latitude and a longitude, as numbers$/,
      `Fill in both ${name('lat')} and ${name('lng')}, as numbers`,
    ],
    [
      /^location must have numeric lat and lng$/,
      `${name('lat')} must be a number from -90 to 90, and ${name('lng')} a number from -180 to 180`,
    ],
    [
      /^location is outside this site's map bounds$/,
      `${name('lat')} and ${name('lng')} are outside this site’s map area`,
    ],
    [
      /^tags must be a list of lowercase slugs$/,
      `${name('tags')} can have only lowercase letters, digits and single hyphens, with commas between the tags`,
    ],
    [
      /^main_photo must be .*/,
      `${name('mainPhoto')} needs the line or web address of one photo on this site`,
    ],
    [/^summary must be text of /, `${name('summary')} must be `],
    [/^The description of your change /, `${name('editSummary')} `],
  ];
  const inWords = (error: string) => {
    const rule = rules.find(([words]) => words.test(error));
    if (!rule) return error.replace(/^[a-z]/, (c) => c.toUpperCase());
    const [words, text] = rule;
    return error.replace(words, (_, quoted: string) =>
      typeof text === 'string' ? text : text(quoted),
    );
  };
  // Core writes some messages without a period, because the API and the seed tools join them.
  return errors.map((error) => inWords(error).replace(/(?<![.?!])$/, '.'));
}
