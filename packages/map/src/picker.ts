/**
 * The map in the editor that sets the location of a page. The latitude and longitude fields hold
 * the value, as they do without the map: the picker reads them and writes them.
 */
import { Marker } from 'maplibre-gl';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { button } from './controls.js';
import type { LngLat, PickerMapOptions } from './options.js';
import { fieldsAt, pointIn } from './point.js';

/** Near enough to tell one building from the next. */
const POINT_ZOOM = 16;

/** The default marker is a pin of 27 by 41 pixels. This makes it large enough for a finger. */
const MARKER_SCALE = 1.25;
/** From the middle of the pin to its tip, which stands on the point. */
const MARKER_OFFSET: [number, number] = [0, -18];

export interface Picker {
  /** Where the map starts. */
  center: LngLat;
  zoom: number;
  addTo(map: MapLibreMap): void;
}

export function createPicker(section: HTMLElement, options: PickerMapOptions): Picker {
  const form = section.closest('form');
  const lat = form?.querySelector<HTMLInputElement>('input[name="lat"]');
  const lng = form?.querySelector<HTMLInputElement>('input[name="lng"]');
  if (!lat || !lng) throw new Error('The form has no fields for the location');
  const { bounds } = options;
  const read = () => pointIn({ lat: lat.value, lng: lng.value }, bounds);
  const start = read();

  return {
    ...(typeof start === 'string'
      ? { center: options.center, zoom: options.zoom }
      : { center: start, zoom: POINT_ZOOM }),

    addTo(map) {
      const marker = new Marker({
        draggable: true,
        // The theme sets the color, so the marker follows dark mode.
        color: 'currentColor',
        scale: MARKER_SCALE,
        offset: MARKER_OFFSET,
        className: 'map-pin',
      });
      const pin = marker.getElement();
      pin.setAttribute('aria-label', 'Marker. Move it with the arrow keys.');

      const status = document.createElement('p');
      status.className = 'map-picker-status';
      status.setAttribute('role', 'status');
      const remove = button('Remove the marker', () => {
        write('', '');
        // The button is about to be disabled, which would lose the focus.
        middle.focus();
      });
      // With a keyboard, the arrow keys move the map under its middle.
      const middle = button('Move the marker to the center', () => pick(map.getCenter().toArray()));

      /** Shows on the map what the fields say. */
      const show = () => {
        const point = read();
        const hasPoint = typeof point !== 'string';
        remove.disabled = !hasPoint;
        if (!hasPoint) {
          marker.remove();
          status.textContent =
            point === 'empty'
              ? 'This page has no location yet.'
              : 'The latitude and longitude below aren’t a location on this map.';
          return;
        }
        marker.setLngLat(point);
        // `addTo` takes a marker off the page first, and the marker would lose the focus.
        if (!pin.isConnected) marker.addTo(map);
        status.textContent = `The marker is at ${point[1]}, ${point[0]}.`;
        // The arrow keys and the fields can move the marker out of sight.
        if (!map.getBounds().contains(point)) map.easeTo({ center: point });
      };
      const write = (newLat: string, newLng: string) => {
        lat.value = newLat;
        lng.value = newLng;
        // The draft script saves the form after this event.
        lng.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const pick = (point: LngLat) => {
        const fields = fieldsAt(point, bounds);
        write(fields.lat, fields.lng);
      };

      map.on('click', ({ lngLat, originalEvent }) => {
        // A press on the pin is not a press on the ground behind it.
        if (!pin.contains(originalEvent.target as Node | null)) pick(lngLat.toArray());
      });
      marker.on('dragend', () => pick(marker.getLngLat().toArray()));
      for (const field of [lat, lng]) {
        field.addEventListener('input', show);
        // The draft script sends this one when it fills the form.
        field.addEventListener('change', show);
      }

      const actions = document.createElement('div');
      actions.className = 'map-picker-actions';
      actions.append(middle, remove);
      // First the text, then the element: a screen reader reads out only later changes.
      show();
      section.after(actions, status);
    },
  };
}
