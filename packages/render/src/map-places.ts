import type { MapKind, PageSummary, PlaceSymbol } from '@local-gazetteer/core';
import { currentPlaceType, isOnMap, mapKind, routesFor } from '@local-gazetteer/core';
import type { VocabularyContext } from './context.js';

/** What the map script knows about a place, besides its point. */
export interface MapPlace {
  path: string;
  title: string;
  /** The name of the primary place type. */
  type?: string;
  symbol?: PlaceSymbol;
  /** Left out for something of today. The map shows the others only with the history. */
  kind?: MapKind;
  summary?: string;
}

/**
 * The places on the map, as GeoJSON. The map script reads this file, and never the database.
 * `planRender` in core decides when to render it again: a new field here needs a change to
 * `onMap` there.
 */
export function renderMapPlaces(ctx: VocabularyContext, pages: readonly PageSummary[]): string {
  const routes = routesFor(ctx.config);
  const features = pages
    .filter(isOnMap)
    // The order of the database can change with an edit. This order never does.
    .sort((a, b) => (a.slug < b.slug ? -1 : 1))
    .map((page) => {
      const type = currentPlaceType(ctx.vocabulary, page.placeType);
      const kind = mapKind(page);
      const properties: MapPlace = {
        path: routes.pagePath(page.slug),
        title: page.title,
        ...(type ? { type: type.name } : {}),
        ...(type?.symbol ? { symbol: type.symbol } : {}),
        ...(kind ? { kind } : {}),
        ...(page.summary ? { summary: page.summary } : {}),
      };
      return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [page.location.lng, page.location.lat] },
        properties,
      };
    });
  return JSON.stringify({ type: 'FeatureCollection', features });
}
