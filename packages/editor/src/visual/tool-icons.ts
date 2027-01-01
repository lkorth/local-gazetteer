/** The pictures on the tools: lines on a 24 by 24 grid, like the other icons of the site. */

const BOLD = { width: 3 };

/** The lines of each picture, and how wide they are if not as usual. */
const PICTURES = {
  heading: ['M5 4v16M19 4v16M5 12h14', BOLD],
  smallHeading: ['M8 10v10M16 10v10M8 15h8', BOLD],
  bold: ['M7 4h6a4 4 0 0 1 0 8H7zM7 12h7a4 4 0 0 1 0 8H7z', BOLD],
  italic: ['M10 4h8M6 20h8M14 4l-4 16'],
  list: ['M9.5 6H21M9.5 12H21M9.5 18H21M4 5.5h1v1H4zM4 11.5h1v1H4zM4 17.5h1v1H4z'],
  numberedList: [
    'M11 6.5h10M11 17.5h10M4 4.5L5.5 3.5V9.5M3.5 15.5a1.6 1.6 0 0 1 3.2 0c0 1.6-3.2 2.6-3.2 5h3.4',
  ],
  quote: ['M10 7H5v6h5zM10 13c0 3-1.5 4-4 4.5M19 7h-5v6h5zM19 13c0 3-1.5 4-4 4.5'],
  page: ['M18 10V7l-4-4H5v18h6M14 3v4h4M13 17h8M18 14l3 3-3 3'],
  website: [
    'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3z',
  ],
  reference: ['M8 5H4.5v14H8M16 5h3.5v14H16M10.5 9.5l2-1.5v8'],
  photo: ['M3 5h18v14H3zM3 16l5-5 4.5 4.5L15 13l6 4.5M15 8.5h1v1h-1z'],
  table: ['M3 5h18v14H3zM3 10h18M9 5v14M15 5v14'],
  addRow: ['M3 3h18v8H3zM12 3v8M12 14.5v7M8.5 18h7'],
  addColumn: ['M3 3v18h8V3zM3 12h8M14.5 12h7M18 8.5v7'],
  removeRow: ['M3 3h18v8H3zM12 3v8M9.5 15.5l5 5M14.5 15.5l-5 5'],
  removeColumn: ['M3 3v18h8V3zM3 12h8M15.5 9.5l5 5M20.5 9.5l-5 5'],
  removeTable: ['M21 11V4H3v15h9M3 9h18M10 4v15M16 15.5l5 5M21 15.5l-5 5'],
  undo: ['M8 4.5l-4.5 4.5 4.5 4.5M3.5 9H14a5.5 5.5 0 0 1 0 11h-4'],
  redo: ['M16 4.5l4.5 4.5-4.5 4.5M20.5 9H10a5.5 5.5 0 0 0 0 11h4'],
} satisfies Record<string, [lines: string, options?: { width: number }]>;

export type ToolIcon = keyof typeof PICTURES;

const SVG = 'http://www.w3.org/2000/svg';

/** A picture beside the name of a tool, so screen readers skip it. */
export function toolIcon(name: ToolIcon): SVGElement {
  const [lines, options]: [string, { width: number }?] = PICTURES[name];
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', lines);
  if (options) path.setAttribute('stroke-width', String(options.width));
  svg.append(path);
  return svg;
}
