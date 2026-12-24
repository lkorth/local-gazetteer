/** The custom properties of the theme that the map reads, without `--color-`. */
export const MAP_COLORS = [
  'surface',
  'sunk',
  'text',
  'muted',
  'border',
  'control',
  'accent',
  'map-water',
  'map-green',
] as const;

export type MapColors = Record<(typeof MAP_COLORS)[number], string>;

/** Reads the colors of the theme, for the color mode that shows now. */
export function readColors(property: (name: string) => string): MapColors {
  return Object.fromEntries(
    MAP_COLORS.map((name) => [name, property(`--color-${name}`).trim()]),
  ) as MapColors;
}
