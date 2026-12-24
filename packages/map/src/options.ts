/** A point as MapLibre and GeoJSON write it: longitude first. */
export type LngLat = [lng: number, lat: number];

/** South-west and north-east corners. */
export type MapBounds = [LngLat, LngLat];

interface BaseOptions {
  center: LngLat;
  zoom: number;
  /** The path of the PMTiles file, if the instance has one. */
  basemap?: string;
}

/** The map of the locality, on the home page. */
export interface LocalityMapOptions extends BaseOptions {
  kind: 'locality';
  /** The path of the places, as GeoJSON. */
  places: string;
  bounds: MapBounds;
}

/** The map of one place, on its page: a still picture with the place in the center. */
export interface PlaceMapOptions extends BaseOptions {
  kind: 'place';
  /** The name of the symbol on the marker. */
  symbol: string;
}

/** The map in the editor, which sets the location of a page. */
export interface PickerMapOptions extends BaseOptions {
  kind: 'picker';
  bounds: MapBounds;
}

export type MapOptions = LocalityMapOptions | PlaceMapOptions | PickerMapOptions;

/** Reads the data attributes that `render` writes, or returns null if one is damaged. */
export function readOptions(data: Readonly<Record<string, string | undefined>>): MapOptions | null {
  const center = numbers(data.center, 2);
  const zoom = numbers(data.zoom, 1);
  if (!center || !zoom) return null;
  const base: BaseOptions = {
    center: center as LngLat,
    zoom: zoom[0] as number,
    ...(data.basemap ? { basemap: data.basemap } : {}),
  };
  if (data.symbol) return { ...base, kind: 'place', symbol: data.symbol };

  const corners = numbers(data.bounds, 4);
  if (!corners) return null;
  const [west, south, east, north] = corners as [number, number, number, number];
  const bounds: MapBounds = [
    [west, south],
    [east, north],
  ];
  if (data.picker !== undefined) return { ...base, kind: 'picker', bounds };
  return data.places ? { ...base, kind: 'locality', places: data.places, bounds } : null;
}

function numbers(value: string | undefined, count: number): number[] | null {
  if (!value) return null;
  const parts = value.split(',').map(Number);
  return parts.length === count && parts.every(Number.isFinite) ? parts : null;
}
