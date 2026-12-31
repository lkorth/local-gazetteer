import type { MapPlace } from '@local-gazetteer/render';
import type { LngLat } from './options.js';

/** A place in the file that `renderMapPlaces` writes. */
export interface PlaceFeature {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: LngLat };
  properties: MapPlace;
}

/**
 * The places that the map draws. MapLibre gets no others, because a group would count them. Only
 * what belongs to the past has a `kind`.
 */
export function placesToDraw(
  places: readonly PlaceFeature[],
  showsHistory: boolean,
): PlaceFeature[] {
  return places.filter(({ properties }) => showsHistory || !properties.kind);
}

/** The most places that the card lists for one press. */
export const MAX_CARD_PLACES = 8;

/** A place that was drawn near the pointer, with its distance from it in pixels. */
export interface NearbyPlace {
  place: MapPlace;
  distance: number;
}

/** A group of places that was drawn near the pointer. */
export interface NearbyGroup {
  group: PlaceGroup;
  distance: number;
}

export type NearbyMark = NearbyPlace | NearbyGroup;

export interface PlaceGroup {
  /** The name that MapLibre has for it. */
  id: number;
  center: LngLat;
}

/**
 * What a press on the map opens: the group, if that is the nearest, or else the places to list.
 * The distances are from the edges, because the marks have different sizes.
 */
export function pressed(nearby: readonly NearbyMark[]): PlaceGroup | MapPlace[] {
  const [nearest] = [...nearby].sort((a, b) => a.distance - b.distance);
  if (nearest && 'group' in nearest) return nearest.group;
  return placesToList(nearby.filter((mark) => 'place' in mark));
}

/**
 * The places to list for a press on the map: the nearest first, each one once. The map can
 * return a place twice, when it lies on the edge of two tiles.
 */
export function placesToList(nearby: readonly NearbyPlace[]): MapPlace[] {
  const seen = new Set<string>();
  return [...nearby]
    .sort((a, b) => a.distance - b.distance)
    .map(({ place }) => place)
    .filter(({ path }) => !seen.has(path) && seen.add(path))
    .slice(0, MAX_CARD_PLACES);
}
