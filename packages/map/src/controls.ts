import type { MapKind } from '@local-gazetteer/core';
import type { MapPlace } from '@local-gazetteer/render';

/** The buttons on the map, the checkbox below it and the card beside it. They are built with DOM methods, never from HTML. */

export function zoomButtons(zoomIn: () => void, zoomOut: () => void): HTMLElement {
  const box = document.createElement('div');
  box.className = 'map-zoom';
  box.append(button('Zoom in', zoomIn), button('Zoom out', zoomOut));
  return box;
}

export function button(text: string, action: () => void): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = text;
  element.addEventListener('click', action);
  return element;
}

/**
 * Fills the element that the page keeps for the checkbox "History". `count` is the number of pages
 * that it adds to the map.
 */
export function historyBox(
  box: HTMLElement,
  count: number,
  isShown: boolean,
  onChange: (isShown: boolean) => void,
): void {
  const heading = document.createElement('span');
  heading.id = 'map-layers-label';
  heading.textContent = 'Also show on the map';
  box.setAttribute('role', 'group');
  box.setAttribute('aria-labelledby', heading.id);
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = isShown;
  input.addEventListener('change', () => onChange(input.checked));
  const label = document.createElement('label');
  label.className = 'check';
  label.append(input, ` History (${count})`);
  box.replaceChildren(heading, label);
}

export interface PlaceCard {
  element: HTMLElement;
  show(places: readonly MapPlace[]): void;
  hide(): void;
}

/**
 * The card with the places that the reader pressed. It takes the focus, so it is read out.
 * `onClose` runs when the reader closes it, to put the focus back on the map.
 */
export function placeCard(onClose: () => void): PlaceCard {
  const element = document.createElement('div');
  element.className = 'map-card';
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', 'Places here');
  element.tabIndex = -1;
  element.hidden = true;
  const list = document.createElement('ul');
  const hide = () => {
    element.hidden = true;
  };
  const close = () => {
    hide();
    onClose();
  };
  element.append(list, button('Close', close));
  element.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });
  return {
    element,
    hide,
    show(places) {
      list.replaceChildren(...places.map((place) => placeRow(place, places.length === 1)));
      element.hidden = false;
      element.focus({ preventScroll: true });
      // The card can be below the screen. This moves the page no more than it has to.
      element.scrollIntoView({ block: 'nearest' });
    },
  };
}

/** What the card says next to the place type, in the words that `formerLabel` in render has. */
const KIND_LABELS: Partial<Record<MapKind, string>> = { former: 'Former', ended: 'Ended' };

function placeRow(place: MapPlace, withSummary: boolean): HTMLLIElement {
  const row = document.createElement('li');
  const link = document.createElement('a');
  link.href = place.path;
  link.textContent = place.title;
  row.append(link);
  const kind = [place.type, place.kind && KIND_LABELS[place.kind]].filter(Boolean).join(' · ');
  if (kind) {
    const type = document.createElement('span');
    type.className = 'map-card-type';
    type.textContent = kind;
    row.append(' ', type);
  }
  if (withSummary && place.summary) {
    const summary = document.createElement('p');
    summary.textContent = place.summary;
    row.append(summary);
  }
  return row;
}
