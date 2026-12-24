import type { LngLat, MapBounds } from './options.js';

/** The values of the latitude and longitude fields of the editor. */
export interface PointFields {
  lat: string;
  lng: string;
}

/** About one meter. More digits would only show where the finger was. */
const DIGITS = 5;

/**
 * A point on the map, as the editor's fields write it. The server refuses a point outside the
 * bounds, and a marker can be dragged past them, so such a point moves to the edge.
 */
export function fieldsAt(
  [lng, lat]: LngLat,
  [[west, south], [east, north]]: MapBounds,
): PointFields {
  return { lat: fieldText(lat, south, north), lng: fieldText(lng, west, east) };
}

function fieldText(value: number, min: number, max: number): string {
  const rounded = Number(value.toFixed(DIGITS));
  // Clamped after rounding, because rounding can cross an edge that has more digits.
  return String(Math.min(Math.max(rounded, min), max));
}

/** The point that the fields name: `empty` if both are, or `invalid` if the map cannot show it. */
export function pointIn(
  { lat, lng }: PointFields,
  [[west, south], [east, north]]: MapBounds,
): LngLat | 'empty' | 'invalid' {
  const texts = [lng.trim(), lat.trim()];
  if (texts.every((text) => text === '')) return 'empty';
  // An empty text would read as zero.
  const [x, y] = texts.map((text) => (text === '' ? NaN : Number(text))) as LngLat;
  return x >= west && x <= east && y >= south && y <= north ? [x, y] : 'invalid';
}
