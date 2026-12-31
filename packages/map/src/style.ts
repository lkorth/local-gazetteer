import type {
  ExpressionSpecification,
  FilterSpecification,
  LayerSpecification,
  SourceSpecification,
  StyleSpecification,
} from 'maplibre-gl';
import type { MapColors } from './colors.js';
import type { LngLat } from './options.js';

/** The layer of the markers, which the map asks what is under the pointer. */
export const PLACES_LAYER = 'places';

/** The layer of the groups, which stand for places that would cover each other. */
export const GROUPS_LAYER = 'groups';
/** The source of both layers. */
export const PLACES_SOURCE = 'places';

/** The names of the pictures that `icons.ts` draws: `place-cafe`, `place-dot`. */
export const ICON_PREFIX = 'place-';
/** The same pictures for what belongs to the past: `past-cafe`, `past-dot`. */
export const PAST_ICON_PREFIX = 'past-';
/** The ring of a group, with its width: `group-36`. */
export const GROUP_ICON_PREFIX = 'group-';

/** The width of a place on the page, in CSS pixels. */
export const PLACE_SIZE = 30;
const GROUP_SIZE = 36;
/** Three digits and more need a wider ring. */
const LARGE_GROUP_SIZE = 46;
const LARGE_GROUP_FROM = 100;

/** The width of a group with this many places. */
export function groupSize(count: number): number {
  return count < LARGE_GROUP_FROM ? GROUP_SIZE : LARGE_GROUP_SIZE;
}

/** Places nearer to each other than this many pixels become a group. */
const GROUP_RADIUS = 40;
/** The last zoom level with groups. Closer, places at one point lie on each other. */
const GROUP_MAX_ZOOM = 16;

/**
 * MapLibre reads this as the name of a font on the device, because the style has no font
 * server.
 */
const FONT = ['system-ui,sans-serif'];

/** The kinds of land in the Protomaps basemap that are green. */
const GREEN_LAND = [
  'allotments',
  'cemetery',
  'farmland',
  'forest',
  'garden',
  'golf_course',
  'grass',
  'grassland',
  'meadow',
  'national_park',
  'nature_reserve',
  'orchard',
  'park',
  'pitch',
  'playground',
  'protected_area',
  'recreation_ground',
  'scrub',
  'village_green',
  'wood',
];
const BUILT_LAND = ['aerodrome', 'college', 'hospital', 'industrial', 'school', 'university'];

export interface StyleOptions {
  colors: MapColors;
  /**
   * `list` for the places of the locality, in groups where they are close together. The source
   * starts empty, and `map.ts` fills it. Or the only place on the map. The picker has none.
   */
  places?: 'list' | { point: LngLat; symbol: string };
  /** Full URL of the PMTiles file, if the instance has one. */
  basemapUrl?: string;
}

/**
 * The look of the map, after a printed survey sheet: roads are double lines, water and green
 * land are flat tints, and the places are the symbols of the site. Every color comes from the
 * theme.
 */
export function mapStyle({ colors, places, basemapUrl }: StyleOptions): StyleSpecification {
  return {
    version: 8,
    sources: {
      ...(places ? { [PLACES_SOURCE]: placesSource(places) } : {}),
      ...(basemapUrl ? { basemap: { type: 'vector', url: `pmtiles://${basemapUrl}` } } : {}),
    },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': colors.surface } },
      ...(basemapUrl ? basemapLayers(colors) : []),
      ...(places ? placeLayers(colors) : []),
      ...(places === 'list' ? [groupLayer(colors)] : []),
    ],
  };
}

function placesSource(places: NonNullable<StyleOptions['places']>): SourceSpecification {
  if (places === 'list')
    return {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
      cluster: true,
      clusterRadius: GROUP_RADIUS,
      clusterMaxZoom: GROUP_MAX_ZOOM,
    };
  return {
    type: 'geojson',
    data: {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: places.point },
      properties: { symbol: places.symbol },
    },
  };
}

/** MapLibre adds `point_count` to a group. */
const isPlace: FilterSpecification = ['!has', 'point_count'];
const isPolygon: FilterSpecification = ['==', '$type', 'Polygon'];
const isKind = (...kinds: string[]): FilterSpecification => ['in', 'kind', ...kinds];

/** A width that doubles with each zoom level, as the ground does, from `width` at zoom 15. */
function growing(width: number): ExpressionSpecification {
  return ['interpolate', ['exponential', 1.6], ['zoom'], 11, width / 5, 15, width, 19, width * 6];
}

/** The two lines of a road: a wide one for the edges, and a narrow one on top. */
function road(id: string, kinds: string[], width: number, c: MapColors): LayerSpecification[] {
  const base = {
    type: 'line',
    source: 'basemap',
    'source-layer': 'roads',
    filter: isKind(...kinds),
    layout: { 'line-cap': 'round', 'line-join': 'round' },
  } as const;
  return [
    {
      ...base,
      id: `${id}-edge`,
      paint: { 'line-color': c.control, 'line-width': growing(width) },
    },
    {
      ...base,
      id,
      paint: { 'line-color': c.surface, 'line-width': growing(width * 0.72) },
    },
  ];
}

function basemapLayers(c: MapColors): LayerSpecification[] {
  const layer = (sourceLayer: string) => ({ source: 'basemap', 'source-layer': sourceLayer });
  const label = { 'text-color': c.muted, 'text-halo-color': c.surface, 'text-halo-width': 2 };
  const roads = [
    road('minor-road', ['minor_road'], 7, c),
    road('major-road', ['major_road'], 11, c),
    road('highway', ['highway'], 14, c),
  ];
  return [
    {
      id: 'green-land',
      type: 'fill',
      ...layer('landuse'),
      filter: isKind(...GREEN_LAND),
      paint: { 'fill-color': c['map-green'] },
    },
    {
      id: 'built-land',
      type: 'fill',
      ...layer('landuse'),
      filter: isKind(...BUILT_LAND),
      paint: { 'fill-color': c.sunk },
    },
    {
      id: 'water',
      type: 'fill',
      ...layer('water'),
      filter: isPolygon,
      paint: { 'fill-color': c['map-water'] },
    },
    {
      id: 'stream',
      type: 'line',
      ...layer('water'),
      filter: isKind('river', 'stream', 'canal'),
      paint: { 'line-color': c['map-water'], 'line-width': growing(4) },
    },
    {
      id: 'building',
      type: 'fill',
      ...layer('buildings'),
      minzoom: 14,
      paint: { 'fill-color': c.border },
    },
    {
      id: 'path',
      type: 'line',
      ...layer('roads'),
      filter: isKind('path', 'other'),
      minzoom: 13,
      paint: { 'line-color': c.control, 'line-width': 1.5, 'line-dasharray': [3, 2] },
    },
    // The edges of every road lie under the middle of every road, so crossings stay open.
    ...roads.map(([edge]) => edge as LayerSpecification),
    ...roads.map(([, middle]) => middle as LayerSpecification),
    {
      id: 'rail',
      type: 'line',
      ...layer('roads'),
      filter: isKind('rail'),
      paint: { 'line-color': c.muted, 'line-width': 1.5 },
    },
    {
      id: 'rail-ties',
      type: 'line',
      ...layer('roads'),
      filter: isKind('rail'),
      minzoom: 13,
      paint: { 'line-color': c.muted, 'line-width': 7, 'line-dasharray': [0.2, 1.8] },
    },
    {
      id: 'boundary',
      type: 'line',
      ...layer('boundaries'),
      paint: { 'line-color': c.muted, 'line-width': 1, 'line-dasharray': [6, 3, 1, 3] },
    },
    {
      id: 'water-name',
      type: 'symbol',
      ...layer('water'),
      minzoom: 12,
      layout: {
        'text-field': ['get', 'name'],
        'text-font': FONT,
        'text-size': 14,
        'text-letter-spacing': 0.1,
        'symbol-placement': 'line',
      },
      paint: { ...label, 'text-halo-color': c['map-water'] },
    },
    {
      id: 'road-name',
      type: 'symbol',
      ...layer('roads'),
      minzoom: 14,
      layout: {
        'text-field': ['get', 'name'],
        'text-font': FONT,
        'text-size': 14,
        'symbol-placement': 'line',
      },
      paint: label,
    },
  ];
}

/**
 * The names of the places, then their markers. MapLibre makes room for the last layer first,
 * so a name never covers a marker. It moves to another side, or waits for a closer look.
 */
function placeLayers(c: MapColors): LayerSpecification[] {
  return [
    {
      id: 'place-name',
      type: 'symbol',
      source: PLACES_SOURCE,
      filter: isPlace,
      minzoom: 14,
      layout: {
        'text-field': ['get', 'title'],
        'text-font': FONT,
        'text-size': 16,
        'text-variable-anchor': ['top', 'left', 'right', 'bottom'],
        'text-radial-offset': 1.1,
        'text-justify': 'auto',
        'text-max-width': 9,
      },
      paint: { 'text-color': c.text, 'text-halo-color': c.surface, 'text-halo-width': 2 },
    },
    {
      id: PLACES_LAYER,
      type: 'symbol',
      source: PLACES_SOURCE,
      filter: isPlace,
      layout: {
        'icon-image': [
          'concat',
          ['case', ['has', 'kind'], PAST_ICON_PREFIX, ICON_PREFIX],
          ['coalesce', ['get', 'symbol'], 'dot'],
        ],
        // Every place shows, even where two overlap. A press then lists them all.
        'icon-allow-overlap': true,
      },
    },
  ];
}

/** A ring with the number of places in it. It comes last, so the names make room for it too. */
function groupLayer(c: MapColors): LayerSpecification {
  return {
    id: GROUPS_LAYER,
    type: 'symbol',
    source: PLACES_SOURCE,
    filter: ['has', 'point_count'],
    layout: {
      'icon-image': [
        'step',
        ['get', 'point_count'],
        `${GROUP_ICON_PREFIX}${GROUP_SIZE}`,
        LARGE_GROUP_FROM,
        `${GROUP_ICON_PREFIX}${LARGE_GROUP_SIZE}`,
      ],
      'icon-allow-overlap': true,
      // From 1,000 on, this is `1.2k`.
      'text-field': ['get', 'point_count_abbreviated'],
      'text-font': FONT,
      'text-size': 16,
      // MapLibre centers the line of text, and digits sit low in it.
      'text-offset': [0, -0.1],
      'text-allow-overlap': true,
    },
    paint: { 'text-color': c.text },
  };
}
