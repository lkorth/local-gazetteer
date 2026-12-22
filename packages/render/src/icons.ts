import type { PlaceSymbol } from '@local-gazetteer/core';
import type { RawHtml } from './html.js';
import { html } from './html.js';

/** Line drawings on a 24 by 24 grid. */
const PATHS = {
  edit: 'M4 20l1-5L16 4l4 4L9 19zM13.5 6.5l4 4',
  history: 'M12 7v5l3.5 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
  problem: 'M12 4L2.5 20h19zM12 10v4.5M12 17v.5',
} as const;

/** A picture beside a word that says the same, so screen readers skip it. */
export function icon(name: keyof typeof PATHS): RawHtml {
  return html`<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="${PATHS[name]}"/></svg>`;
}

const SYMBOL_PATHS: Readonly<Record<PlaceSymbol, string>> = {
  restaurant: 'M6 3v5a2.5 2.5 0 0 0 5 0V3M8.5 3v18M17 21v-7h-2.5c0-5 .8-9 2.5-11z',
  cafe: 'M4 9h12v6a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4zM16 10h2a2.5 2.5 0 0 1 0 5h-2M8 3v3M12 3v3',
  bar: 'M5 4h14l-7 8zM12 12v8M8 20h8',
  shop: 'M4 10v10h16V10M3 10l2-6h14l2 6zM10 20v-6h4v6',
  tools: 'M6 4h9l4 4v2H6zM9.5 10v11h3.5V10',
  park: 'M12 21v-5M12 3l5 6h-2.5l4 7h-13l4-7H7z',
  trail: 'M7 21c0-5 10-4 10-9S7 8 7 3',
  water: 'M3 8c3-3 6 3 9 0s6 3 9 0M3 13c3-3 6 3 9 0s6 3 9 0M3 18c3-3 6 3 9 0s6 3 9 0',
  bridge: 'M2 16h20M5 20V7M19 20V7M5 8c3 7 11 7 14 0',
  civic: 'M3 9l9-5 9 5zM5 9v8M10 9v8M14 9v8M19 9v8M3 20h18M4 17h16',
  library: 'M12 6c-2-1.5-5-2-8-2v14c3 0 6 .5 8 2 2-1.5 5-2 8-2V4c-3 0-6 .5-8 2zM12 6v14',
  mail: 'M3 6h18v12H3zM3 6.5l9 7 9-7',
  cemetery: 'M7 20V9a5 5 0 0 1 10 0v11M4 20h16M10 10h4M10 13.5h4',
  worship: 'M6 21V11l6-8 6 8v10zM10 21v-4a2 2 0 0 1 4 0v4',
  'historic-building': 'M3 11l9-7 9 7M5 9.5V20h14V9.5M10 20v-6h4v6M16.5 4v3',
  monument: 'M9 17l1-11 2-3 2 3 1 11M6 21h12M7 17h10v4H7z',
  school: 'M4 20v-9h16v9zM12 11V3l5 2-5 2.2M10 20v-4h4v4',
  health: 'M9 4h6v5h5v6h-5v5H9v-5H4V9h5z',
  farm: 'M4 20V10l3-5h10l3 5v10zM9 20v-6h6v6zM9 14l6 6',
  'ball-field': 'M12 3l9 9-9 9-9-9zM12 13l3 3-3 3-3-3z',
  lodging:
    'M3 5v14M3 16h18v3M21 16v-2.5a3 3 0 0 0-3-3h-7V16M7 13a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
  tent: 'M10.5 3L21 20H3L13.5 3M12 13l-3.5 7M12 13l3.5 7',
  station: 'M5 4h14v13H5zM5 11h14M8 17v3M16 17v3M8 14h.5M15.5 14h.5',
};

const DOT = 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z';

/**
 * The symbol of a group or a place type, beside its name or beside the name of a place. With
 * no symbol it is a plain dot. A trail has a dashed line, as on a map.
 */
export function placeSymbol(symbol: PlaceSymbol | undefined): RawHtml {
  return html`<svg class="icon symbol symbol--${symbol ?? 'dot'}" aria-hidden="true" viewBox="0 0 24 24"><path d="${symbol ? SYMBOL_PATHS[symbol] : DOT}"/></svg>`;
}
