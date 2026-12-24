import { isInsideBounds } from '@local-gazetteer/core';
import { PMTiles } from 'pmtiles';
import { describe, expect, it } from 'vitest';
import config from '../gazetteer.config.js';
import { buildArchive } from '../scripts/basemap/archive.js';
import { DRAWING } from '../scripts/basemap/drawing.js';

const { bounds, center, zoom } = config.map;
const archive = buildArchive(DRAWING, bounds);
const reader = new PMTiles({
  getKey: () => 'anytown',
  getBytes: async (offset, length) => ({
    data: archive.slice(offset, offset + length).buffer,
  }),
});

/** The tile with the center of the map, at a zoom level. */
function centerTile(z: number): [number, number, number] {
  const sin = Math.sin((center.lat * Math.PI) / 180);
  const x = ((center.lng + 180) / 360) * 2 ** z;
  const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 2 ** z;
  return [z, Math.floor(x), Math.floor(y)];
}

describe('the basemap of Anytown', () => {
  it('is an archive that the PMTiles reader accepts', async () => {
    const header = await reader.getHeader();
    expect(header.specVersion).toBe(3);
    expect(header.minLon).toBeCloseTo(bounds.sw.lng);
    expect(header.maxLat).toBeCloseTo(bounds.ne.lat);
    expect(header.maxZoom).toBe(zoom);
  });

  it('has the layers and the names of the drawing in the tile at the center', async () => {
    const tile = await reader.getZxy(...centerTile(zoom));
    const text = new TextDecoder().decode(tile?.data);
    for (const word of [...Object.keys(DRAWING), 'Main Street', 'village_green'])
      expect(text).toContain(word);
    expect(await reader.getZxy(zoom, 0, 0)).toBeUndefined();
  });

  it('is the same each time, because browsers keep a file with the same name', () => {
    expect(buildArchive(DRAWING, bounds)).toEqual(archive);
  });

  it('puts every building inside the bounds of the map', () => {
    for (const { geometry } of DRAWING.buildings) {
      const ring = geometry.type === 'Polygon' ? (geometry.coordinates[0] ?? []) : [];
      expect(ring.length).toBeGreaterThan(0);
      for (const [lng, lat] of ring) expect(isInsideBounds({ lat, lng }, bounds)).toBe(true);
    }
  });
});
