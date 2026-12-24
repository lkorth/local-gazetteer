/**
 * The streets, the river and the land of Anytown, which exist nowhere else. The layers and the
 * `kind` values are those of the Protomaps basemap, so the engine draws them like any other
 * map data. Points are longitude first, as in GeoJSON.
 */
type Point = [lng: number, lat: number];

export interface DrawnFeature {
  type: 'Feature';
  geometry:
    { type: 'LineString'; coordinates: Point[] } | { type: 'Polygon'; coordinates: Point[][] };
  properties: { kind: string; name?: string };
}

export type Drawing = Record<'landuse' | 'water' | 'buildings' | 'roads', DrawnFeature[]>;

const line = (kind: string, name: string | null, ...coordinates: Point[]): DrawnFeature => ({
  type: 'Feature',
  geometry: { type: 'LineString', coordinates },
  properties: { kind, ...(name ? { name } : {}) },
});

const area = (kind: string, ring: Point[], name?: string): DrawnFeature => ({
  type: 'Feature',
  geometry: { type: 'Polygon', coordinates: [[...ring, ring[0] as Point]] },
  properties: { kind, ...(name ? { name } : {}) },
});

const box = (kind: string, west: number, south: number, east: number, north: number) =>
  area(kind, [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
  ]);

/** A smooth line through the points (Catmull-Rom). */
function smooth(points: readonly Point[], steps = 8): Point[] {
  const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))] as Point;
  const result: Point[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let step = 0; step < steps; step++) {
      const t = step / steps;
      const axis = (k: 0 | 1) =>
        0.5 *
        (2 * b[k] +
          (c[k] - a[k]) * t +
          (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t ** 2 +
          (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t ** 3);
      result.push([axis(0), axis(1)]);
    }
  }
  return [...result, at(points.length - 1)];
}

const RIVER = smooth([
  [-100.075, 39.9865],
  [-100.052, 39.9905],
  [-100.032, 39.988],
  [-100.017, 39.9915],
  [-100.0095, 39.9936],
  [-100.003, 39.9921],
  [-99.996, 39.9925],
  [-99.984, 39.9897],
  [-99.968, 39.9912],
  [-99.95, 39.9878],
  [-99.925, 39.99],
]);
const HALF_WIDTH = 0.00045;
const riverBanks: Point[] = [
  ...RIVER.map(([x, y]): Point => [x, y + HALF_WIDTH]),
  ...RIVER.toReversed().map(([x, y]): Point => [x, y - HALF_WIDTH]),
];

/** The streets of the 1871 plat, a grid around Courthouse Square. */
const GRID_LNG = { Mill: -100.0059, Depot: -100.0038, Hill: -100.0017, Orchard: -99.9996 };
const GRID_LAT = { River: 39.9976, Second: 40.0009, Walnut: 40.0025, Cottonwood: 40.0041 };
const WEST = -100.0059;
const EAST = -99.9954;
const MAIN = 39.9992;

/** A row of buildings along the north and the south side of each block of the plat. */
function blocks(): DrawnFeature[] {
  const lats = [GRID_LAT.River, MAIN, GRID_LAT.Second, GRID_LAT.Walnut, GRID_LAT.Cottonwood];
  const lngs = [WEST, -100.0038, -100.0017, -99.9996, -99.9975, EAST];
  const result: DrawnFeature[] = [];
  for (let row = 0; row < lats.length - 1; row++)
    for (let column = 0; column < lngs.length - 1; column++) {
      // The square has no buildings.
      if (row === 1 && column === 2) continue;
      const [south, north] = [lats[row] as number, lats[row + 1] as number];
      const west = lngs[column] as number;
      for (let i = 0; i < 4; i++) {
        const x = west + 0.0003 + i * 0.00042;
        const depth = 0.00026 + ((row * 7 + column * 3 + i * 5) % 4) * 0.00005;
        result.push(
          box('building', x, south + 0.0002, x + 0.0003, south + 0.0002 + depth),
          box('building', x, north - 0.0002 - depth, x + 0.0003, north - 0.0002),
        );
      }
    }
  return result;
}

export const DRAWING: Drawing = {
  landuse: [
    box('village_green', -100.0015, 39.9994, -99.9998, 40.0007),
    box('park', -100.0024, 39.9928, -99.9972, 39.9951),
    area('wood', [
      [-100.017, 40.0095],
      [-100.0095, 40.0105],
      [-100.0088, 40.0165],
      [-100.0125, 40.021],
      [-100.0185, 40.018],
    ]),
    box('farmland', -99.9735, 39.9935, -99.9665, 40.0012),
    box('orchard', -99.9885, 39.9935, -99.9762, 40.0012),
    box('farmland', -99.9735, 40.0032, -99.9665, 40.0065),
    box('cemetery', -100.0118, 40.0032, -100.0084, 40.0058),
    box('school', -99.9985, 40.0143, -99.9935, 40.0178),
    box('school', -100.0045, 40.0112, -100.0022, 40.0132),
    box('industrial', -100.0285, 39.9995, -100.0165, 40.0055),
  ],
  water: [area('river', riverBanks), line('river', 'Little Muddy River', ...RIVER)],
  buildings: [
    ...blocks(),
    // The warehouses of the Mill District.
    ...[-100.0272, -100.0251, -100.0232, -100.0211, -100.0192].flatMap((x) => [
      box('building', x, 40.0004, x + 0.0011, 40.0011),
      box('building', x, 40.0021, x + 0.0009, 40.003),
    ]),
    box('building', -99.9972, 40.0153, -99.9955, 40.0163),
    box('building', -100.0038, 40.0119, -100.0028, 40.0126),
    box('building', -100.0092, 39.9947, -100.0087, 39.995),
  ],
  roads: [
    line('major_road', 'Main Street', [-100.08, MAIN], [-100.03, MAIN], [EAST, MAIN], [-99.92, 40]),
    line(
      'major_road',
      'Hill Street',
      [-100.0017, 39.94],
      [-100.0017, 40.0041],
      [-100.0008, 40.008],
      [-99.9998, 40.0185],
      [-99.9998, 40.06],
    ),
    ...Object.entries(GRID_LAT).map(([name, lat]) =>
      line('minor_road', `${name} Street`, [WEST, lat], [EAST, lat]),
    ),
    ...Object.entries(GRID_LNG)
      .filter(([name]) => name !== 'Hill')
      .map(([name, lng]) =>
        line('minor_road', `${name} Street`, [lng, GRID_LAT.River], [lng, GRID_LAT.Cottonwood]),
      ),
    line(
      'minor_road',
      'Schoolhouse Street',
      [-99.9975, GRID_LAT.River],
      [-99.9975, 40.0041],
      [-99.9948, 40.0085],
      [-99.9945, 40.0141],
      [-99.9998, 40.0141],
    ),
    line('minor_road', null, [EAST, GRID_LAT.River], [EAST, GRID_LAT.Cottonwood]),
    line(
      'minor_road',
      null,
      [-99.9945, 40.0108],
      [-100.0008, 40.0108],
      [-100.0062, 40.0108],
      [-100.0062, 40.0145],
      [-99.9998, 40.0141],
    ),
    line('minor_road', 'Depot Street', [-100.0125, 39.9974], [-100.0059, 39.9976]),
    line('minor_road', null, [-100.0125, 39.9974], [-100.0125, MAIN]),
    // The Mill District.
    ...[-100.0278, -100.0238, -100.0198, -100.0162].map((x) =>
      line('minor_road', null, [x, MAIN], [x, 40.0058]),
    ),
    line('minor_road', null, [-100.0278, 40.0016], [-100.0162, 40.0016]),
    line('minor_road', 'Walnut Street', [-100.0278, 40.0036], [-100.0059, 40.0025]),
    // The section roads of Orchard Flats.
    line('minor_road', 'Orchard Road', [-99.9748, 39.978], [-99.9748, 40.022]),
    line('minor_road', null, [-99.965, 39.978], [-99.965, 40.022]),
    line('minor_road', null, [-99.99, 40.0072], [-99.94, 40.0072]),
    line(
      'path',
      'Mill Race Trail',
      [-100.0121, 39.9958],
      [-100.0089, 39.9951],
      [-100.005, 39.9952],
      [-100, 39.9948],
      [-99.992, 39.9938],
      [-99.98, 39.993],
      [-99.9748, 39.9945],
    ),
    line(
      'rail',
      null,
      ...smooth([
        [-100.08, 39.9966],
        [-100.03, 39.9969],
        [-100.012, 39.9968],
        [-99.9985, 39.9967],
        [-99.9928, 39.9985],
        [-99.9912, 40.004],
        [-99.991, 40.02],
        [-99.991, 40.06],
      ]),
    ),
  ],
};
