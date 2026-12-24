import type { MapConfig } from '@local-gazetteer/core';
import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import { Compression, TileType, zxyToTileId } from 'pmtiles';
import type { Drawing } from './drawing.js';

/** The map needs no tiles below this: the whole locality fits on a phone here. */
const MIN_ZOOM = 9;
/** The last zoom level with tiles of its own. The map stretches these tiles further in. */
const MAX_ZOOM = 14;
const HEADER_BYTES = 127;

/**
 * Packs a drawing into a PMTiles archive (version 3). A real instance never needs this: it
 * cuts its region out of the Protomaps basemap (docs/instances.md). The archive has one
 * directory and no compression, which is enough for a small file.
 */
export function buildArchive(drawing: Drawing, bounds: MapConfig['bounds']): Uint8Array {
  const layers = Object.entries(drawing).map(
    ([name, features]) =>
      [
        name,
        new GeoJSONVT({ type: 'FeatureCollection', features }, { maxZoom: MAX_ZOOM, buffer: 64 }),
      ] as const,
  );
  const tiles: { id: number; data: Uint8Array }[] = [];
  for (let z = MIN_ZOOM; z <= MAX_ZOOM; z++) {
    const [west, north] = tileAt(bounds.sw.lng, bounds.ne.lat, z);
    const [east, south] = tileAt(bounds.ne.lng, bounds.sw.lat, z);
    for (let x = west; x <= east; x++)
      for (let y = north; y <= south; y++) {
        const content = layers.flatMap(([name, index]) => {
          const tile = index.getTile(z, x, y);
          return tile ? [[name, tile] as const] : [];
        });
        if (content.length)
          tiles.push({
            id: zxyToTileId(z, x, y),
            data: fromGeojsonVt(Object.fromEntries(content), { version: 2, extent: 4096 }),
          });
      }
  }
  tiles.sort((a, b) => a.id - b.id);

  const directory = encodeDirectory(tiles.map(({ id, data }) => ({ id, length: data.length })));
  const metadata = new TextEncoder().encode(
    JSON.stringify({ vector_layers: layers.map(([id]) => ({ id, fields: {} })) }),
  );
  const tileBytes = tiles.reduce((sum, { data }) => sum + data.length, 0);

  const header = new DataView(new ArrayBuffer(HEADER_BYTES));
  new Uint8Array(header.buffer).set(new TextEncoder().encode('PMTiles'));
  header.setUint8(7, 3);
  const metadataOffset = HEADER_BYTES + directory.length;
  const tileOffset = metadataOffset + metadata.length;
  [
    HEADER_BYTES,
    directory.length,
    metadataOffset,
    metadata.length,
    // No second level of directories.
    tileOffset,
    0,
    tileOffset,
    tileBytes,
    tiles.length,
    tiles.length,
    tiles.length,
  ].forEach((value, i) => header.setBigUint64(8 + i * 8, BigInt(value), true));
  [1, Compression.None, Compression.None, TileType.Mvt, MIN_ZOOM, MAX_ZOOM].forEach((value, i) =>
    header.setUint8(96 + i, value),
  );
  const { sw, ne } = bounds;
  const degrees = (offset: number, ...values: number[]) =>
    values.forEach((value, i) => header.setInt32(offset + i * 4, Math.round(value * 1e7), true));
  degrees(102, sw.lng, sw.lat, ne.lng, ne.lat);
  header.setUint8(118, MAX_ZOOM);
  degrees(119, (sw.lng + ne.lng) / 2, (sw.lat + ne.lat) / 2);

  const archive = new Uint8Array(tileOffset + tileBytes);
  let offset = 0;
  for (const part of [
    new Uint8Array(header.buffer),
    directory,
    metadata,
    ...tiles.map(({ data }) => data),
  ]) {
    archive.set(part, offset);
    offset += part.length;
  }
  return archive;
}

/** The column and the row of the tile with this point (Web Mercator). */
function tileAt(lng: number, lat: number, z: number): [x: number, y: number] {
  const sin = Math.sin((lat * Math.PI) / 180);
  const scale = 2 ** z;
  return [
    Math.floor(((lng + 180) / 360) * scale),
    Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale),
  ];
}

/** The directory: the ids as steps, then the run lengths, the lengths and the offsets. */
function encodeDirectory(entries: readonly { id: number; length: number }[]): Uint8Array {
  const bytes: number[] = [];
  const write = (value: number) => {
    let rest = value;
    while (rest >= 0x80) {
      bytes.push((rest % 0x80) | 0x80);
      rest = Math.floor(rest / 0x80);
    }
    bytes.push(rest);
  };
  write(entries.length);
  entries.forEach(({ id }, i) => write(id - (entries[i - 1]?.id ?? 0)));
  entries.forEach(() => write(1));
  entries.forEach(({ length }) => write(length));
  // Zero means "right after the entry before". The first one holds its offset plus one.
  entries.forEach((_, i) => write(i === 0 ? 1 : 0));
  return new Uint8Array(bytes);
}
