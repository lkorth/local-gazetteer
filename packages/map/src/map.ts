/** Draws the map with MapLibre GL. `start.ts` loads this file only when it can run. */
import type { MapPlace } from '@local-gazetteer/render';
import { Map as MapLibreMap, addProtocol, setWorkerUrl } from 'maplibre-gl';
import type { GeoJSONSource, Point } from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import { readColors } from './colors.js';
import { historyBox, placeCard, zoomButtons } from './controls.js';
import { drawMarker } from './icons.js';
import { readShowsHistory, saveShowsHistory } from './layers.js';
import type { LngLat, MapOptions } from './options.js';
import { readOptions } from './options.js';
import { createPicker } from './picker.js';
import type { NearbyMark, PlaceFeature, PlaceGroup } from './places.js';
import { placesToDraw, pressed } from './places.js';
import type { StyleOptions } from './style.js';
import {
  GROUPS_LAYER,
  PLACES_LAYER,
  PLACES_SOURCE,
  PLACE_SIZE,
  groupSize,
  mapStyle,
} from './style.js';

/** Set by the build. */
declare const MAP_WORKER_URL: string;

/** Half the width of the area around a press, so a finger hits a marker: 48 pixels in all. */
const PRESS_RADIUS = 24;
/** Readers can go one level past the streets of the basemap, which end at 15. */
const MAX_ZOOM = 19;

export function drawMap(section: HTMLElement): void {
  const options = readOptions(section.dataset);
  if (!options) throw new Error('The page describes no map');
  setWorkerUrl(new URL(MAP_WORKER_URL, location.href).href);
  addProtocol('pmtiles', new Protocol().tile);

  const url = (path: string) => new URL(path, location.href).href;
  let colors = currentColors();
  const style = () =>
    mapStyle({
      colors,
      ...stylePlaces(options),
      ...(options.basemap ? { basemapUrl: url(options.basemap) } : {}),
    });

  const picker = options.kind === 'picker' ? createPicker(section, options) : null;
  const { center, zoom } = picker ?? options;

  const container = document.createElement('div');
  container.className = 'map-canvas';
  section.append(container);
  let map: MapLibreMap;
  try {
    map = new MapLibreMap({
      container,
      style: style(),
      center,
      zoom,
      maxZoom: MAX_ZOOM,
      // The page shows the credit below the map.
      attributionControl: false,
      ...(options.kind === 'place'
        ? { interactive: false }
        : {
            locale: { 'Map.Title': 'Map. Move it with the arrow keys, zoom with plus and minus' },
            maxBounds: options.bounds,
            // One finger and the wheel scroll the page (decision 0013).
            cooperativeGestures: true,
            // In the picker, the first press of a double click would move the marker.
            doubleClickZoom: options.kind !== 'picker',
            dragRotate: false,
            pitchWithRotate: false,
            touchPitch: false,
          }),
    });
  } catch (error) {
    container.remove();
    throw error;
  }

  // MapLibre asks for each marker when a place first needs it, and again after a new style.
  map.setMissingStyleImageResolver((id) => {
    const marker = drawMarker(id, colors);
    if (marker) map.addImage(id, marker.data, { pixelRatio: marker.pixelRatio });
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    colors = currentColors();
    // A new style from the start, because the markers have other colors too.
    map.setStyle(style(), { diff: false });
  });

  if (options.kind !== 'place') addZoom(section, map);
  const places =
    options.kind === 'locality' ? addPlaces(map, url(options.places), addPresses(map)) : null;
  picker?.addTo(map);
  reportState(section, map, places);
}

/**
 * Says on the page when the map has drawn everything, and what it shows then: longitude, latitude
 * and zoom. The tests wait for this, because groups are drawn some time after a movement ends.
 */
function reportState(section: HTMLElement, map: MapLibreMap, places: Promise<void> | null): void {
  let isWaiting = places !== null;
  void places?.then(() => {
    isWaiting = false;
  });
  const isBusy = () => section.removeAttribute('data-ready');
  map.on('movestart', isBusy);
  map.on('dataloading', isBusy);
  map.on('idle', () => {
    if (isWaiting) return;
    section.dataset.view = [...map.getCenter().toArray(), map.getZoom()].join();
    section.dataset.ready = '';
  });
}

/** What the style draws over the streets. The picker has a marker of its own. */
function stylePlaces(options: MapOptions): Pick<StyleOptions, 'places'> {
  if (options.kind === 'picker') return {};
  return {
    places: options.kind === 'place' ? { point: options.center, symbol: options.symbol } : 'list',
  };
}

function addZoom(section: HTMLElement, map: MapLibreMap): void {
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  section.append(
    zoomButtons(
      () => map.zoomIn(),
      () => map.zoomOut(),
    ),
  );
}

/**
 * A press on a place shows the card, and a press on a group moves the map closer until the group
 * splits. Returns a function that takes back the last press: it hides the card, and the map stays
 * where it is.
 */
function addPresses(map: MapLibreMap): () => void {
  const card = placeCard(() => map.getCanvas().focus({ preventScroll: true }));
  // Beside the map or below it, and not on it, where it would cover most of the map on a phone.
  document.querySelector('[data-map-side]')?.prepend(card.element);

  /** What is drawn in the area around a press. */
  const marksNear = ({ x, y }: Point): NearbyMark[] => {
    // After a change of the color mode, it takes a moment until the new style has its layers.
    if (!map.getLayer(PLACES_LAYER)) return [];
    const features = map.queryRenderedFeatures(
      [
        [x - PRESS_RADIUS, y - PRESS_RADIUS],
        [x + PRESS_RADIUS, y + PRESS_RADIUS],
      ],
      { layers: [PLACES_LAYER, GROUPS_LAYER] },
    );
    return features.flatMap(({ geometry, properties }): NearbyMark[] => {
      if (geometry.type !== 'Point') return [];
      const center = geometry.coordinates as LngLat;
      const at = map.project(center);
      const count = properties.point_count as number | undefined;
      const size = count ? groupSize(count) : PLACE_SIZE;
      const distance = Math.hypot(at.x - x, at.y - y) - size / 2;
      return count
        ? [{ group: { id: properties.cluster_id as number, center }, distance }]
        : [{ place: properties as MapPlace, distance }];
    });
  };

  /** Goes up with everything that the reader does, so a late answer is known. */
  let turn = 0;
  const takeBack = () => {
    turn++;
    card.hide();
  };
  const openGroup = async ({ id, center }: PlaceGroup) => {
    const asked = turn;
    const zoom = await map.getSource<GeoJSONSource>(PLACES_SOURCE)?.getClusterExpansionZoom(id);
    if (zoom === undefined || turn !== asked) return;
    // The group can be from before the end of a movement, and the map never moves away from it.
    map.easeTo({ center, zoom: Math.max(zoom, map.getZoom()) });
  };
  map.on('movestart', () => turn++);
  map.on('click', ({ point }) => {
    takeBack();
    const found = pressed(marksNear(point));
    if (!Array.isArray(found)) {
      // The group can be gone when the question arrives. The reader sees the new ones by then.
      openGroup(found).catch(() => {});
    } else if (found.length) card.show(found);
  });
  map.on('mousemove', ({ point }) => {
    map.getCanvas().style.cursor = marksNear(point).length ? 'pointer' : '';
  });
  return takeBack;
}

/**
 * Draws the places. The page asks for them once, and the map gets them from this list after that, so
 * the checkbox and a change of the color mode work without a connection. The promise ends when
 * the list is there or can't come.
 *
 * What belongs to the past is hidden until the reader asks for it. Without a checkbox to bring it
 * back, the map hides nothing: a site without such pages has no element for the checkbox.
 */
function addPlaces(map: MapLibreMap, url: string, takeBackPress: () => void): Promise<void> {
  const box = document.querySelector<HTMLElement>('[data-map-layers]');
  let places: readonly PlaceFeature[] = [];
  let showsHistory = !box || readShowsHistory(() => window.localStorage);
  const draw = () => {
    void map.getSource<GeoJSONSource>(PLACES_SOURCE)?.setData({
      type: 'FeatureCollection',
      features: placesToDraw(places, showsHistory),
    });
  };
  // Also after a change of the color mode, which starts with a new style.
  map.on('style.load', draw);
  if (box)
    historyBox(box, Number(box.dataset.history), showsHistory, (isShown) => {
      showsHistory = isShown;
      saveShowsHistory(() => window.localStorage, isShown);
      // The card can list a place that is hidden now.
      takeBackPress();
      draw();
    });
  return fetchPlaces(url)
    .then((list) => {
      places = list;
    })
    .catch((error: unknown) => console.warn('The places on the map couldn’t load.', error))
    .then(draw);
}

async function fetchPlaces(url: string): Promise<PlaceFeature[]> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered with HTTP ${response.status}`);
  return ((await response.json()) as { features: PlaceFeature[] }).features;
}

function currentColors() {
  const properties = getComputedStyle(document.documentElement);
  return readColors((name) => properties.getPropertyValue(name));
}
