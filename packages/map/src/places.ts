import type { MapPlace } from '@local-gazetteer/render';

/** The most places that the card lists for one press. */
export const MAX_CARD_PLACES = 8;

/** A place that was drawn near the pointer, with its distance from it in pixels. */
export interface NearbyPlace {
  place: MapPlace;
  distance: number;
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
