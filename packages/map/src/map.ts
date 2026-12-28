/** Draws the map with MapLibre GL. `start.ts` loads this file only when it can run. */
import type { MapPlace } from '@local-gazetteer/render';
import { Map as MapLibreMap, addProtocol, setWorkerUrl } from 'maplibre-gl';
import type { Point } from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import { readColors } from './colors.js';
import type { PlaceCard } from './controls.js';
import { historyBox, placeCard, zoomButtons } from './controls.js';
import { drawMarker } from './icons.js';
import { readShowsHistory, saveShowsHistory } from './layers.js';
import type { MapOptions } from './options.js';
import { readOptions } from './options.js';
import { createPicker } from './picker.js';
import { placesToList } from './places.js';
import { PLACES_LAYER, PLACE_LAYERS, mapStyle, placesFilter } from './style.js';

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
      ...stylePlaces(options, url),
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
  // The tests wait for this.
  map.once('idle', () => section.setAttribute('data-ready', ''));

  if (options.kind !== 'place') addZoom(section, map);
  if (options.kind === 'locality') addHistory(map, addCard(map));
  picker?.addTo(map);
}

/** What the style draws over the streets. The picker has a marker of its own. */
function stylePlaces(options: MapOptions, url: (path: string) => string) {
  if (options.kind === 'picker') return {};
  return {
    places:
      options.kind === 'place'
        ? { point: options.center, symbol: options.symbol }
        : url(options.places),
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

/** The card with the places that a reader presses. */
function addCard(map: MapLibreMap): PlaceCard {
  const card = placeCard(() => map.getCanvas().focus({ preventScroll: true }));
  // Beside the map or below it, and not on it, where it would cover most of the map on a phone.
  document.querySelector('[data-map-side]')?.prepend(card.element);

  const placesNear = (point: Point) => {
    if (!map.getLayer(PLACES_LAYER)) return [];
    const { x, y } = point;
    const features = map.queryRenderedFeatures(
      [
        [x - PRESS_RADIUS, y - PRESS_RADIUS],
        [x + PRESS_RADIUS, y + PRESS_RADIUS],
      ],
      { layers: [PLACES_LAYER] },
    );
    return placesToList(
      features.flatMap(({ geometry, properties }) => {
        if (geometry.type !== 'Point') return [];
        const at = map.project(geometry.coordinates as [number, number]);
        const distance = Math.hypot(at.x - x, at.y - y);
        return [{ place: properties as MapPlace, distance }];
      }),
    );
  };
  map.on('click', ({ point }) => {
    const places = placesNear(point);
    if (places.length) card.show(places);
    else card.hide();
  });
  map.on('mousemove', ({ point }) => {
    map.getCanvas().style.cursor = placesNear(point).length ? 'pointer' : '';
  });
  return card;
}

/**
 * Hides what belongs to the past, until the reader asks for it. Without a checkbox to bring it back,
 * the map hides nothing: a site without such pages has no element for the checkbox.
 */
function addHistory(map: MapLibreMap, card: PlaceCard): void {
  const box = document.querySelector<HTMLElement>('[data-map-layers]');
  if (!box) return;
  const apply = (showsHistory: boolean) => {
    const filter = placesFilter(showsHistory);
    for (const layer of PLACE_LAYERS) if (map.getLayer(layer)) map.setFilter(layer, filter);
  };
  let showsHistory = readShowsHistory(() => window.localStorage);
  // Also after a change of the color mode, which starts with a new style.
  map.on('style.load', () => apply(showsHistory));
  historyBox(box, Number(box.dataset.history), showsHistory, (isShown) => {
    showsHistory = isShown;
    saveShowsHistory(() => window.localStorage, isShown);
    // It can list a place that is hidden now.
    card.hide();
    apply(isShown);
  });
}

function currentColors() {
  const properties = getComputedStyle(document.documentElement);
  return readColors((name) => properties.getPropertyValue(name));
}
