/**
 * The symbols that a group or a place type can have, each with its name in words for the
 * admin form. `packages/render` has a drawing for each one. The keys are stored, so never
 * rename one. An entry with no symbol shows a plain dot.
 */
export const PLACE_SYMBOLS = {
  restaurant: 'Fork and knife',
  cafe: 'Cup',
  bar: 'Glass',
  shop: 'Shop front',
  tools: 'Hammer',
  park: 'Tree',
  trail: 'Trail',
  water: 'Water',
  bridge: 'Bridge',
  civic: 'Columns',
  library: 'Book',
  mail: 'Envelope',
  cemetery: 'Headstone',
  worship: 'Chapel',
  'historic-building': 'House',
  monument: 'Monument',
  school: 'School',
  health: 'Medical cross',
  farm: 'Barn',
  'ball-field': 'Ball field',
  lodging: 'Bed',
  tent: 'Tent',
  station: 'Bus',
} as const satisfies Record<string, string>;

export type PlaceSymbol = keyof typeof PLACE_SYMBOLS;

export function isPlaceSymbol(value: unknown): value is PlaceSymbol {
  return typeof value === 'string' && Object.hasOwn(PLACE_SYMBOLS, value);
}
