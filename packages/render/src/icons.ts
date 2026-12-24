import type { PlaceSymbol } from '@local-gazetteer/core';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { symbolPath } from './symbol-paths.js';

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

/**
 * The symbol of a group or a place type, beside its name or beside the name of a place. With
 * no symbol it is a plain dot. A trail has a dashed line, as on a map.
 */
export function placeSymbol(symbol: PlaceSymbol | undefined): RawHtml {
  return html`<svg class="icon symbol symbol--${symbol ?? 'dot'}" aria-hidden="true" viewBox="0 0 24 24"><path d="${symbolPath(symbol)}"/></svg>`;
}
