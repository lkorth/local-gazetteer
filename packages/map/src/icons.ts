import type { PlaceSymbol } from '@local-gazetteer/core';
import { symbolPath } from '@local-gazetteer/render/symbol-paths';
import type { MapColors } from './colors.js';
import { ICON_PREFIX } from './style.js';

/** The width of a marker on the page, in CSS pixels. */
const SIZE = 30;
/** The picture has more pixels than the marker, so it stays sharp on a dense screen. */
const PIXEL_RATIO = 3;

export interface MarkerPicture {
  data: ImageData;
  pixelRatio: number;
}

/** Draws the marker with this name: the symbol of a place type in a ring. */
export function drawMarker(name: string, colors: MapColors): MarkerPicture | null {
  if (!name.startsWith(ICON_PREFIX)) return null;
  const symbol = name.slice(ICON_PREFIX.length);
  const pixels = SIZE * PIXEL_RATIO;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = pixels;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.scale(PIXEL_RATIO, PIXEL_RATIO);
  context.lineCap = context.lineJoin = 'round';

  context.beginPath();
  context.arc(SIZE / 2, SIZE / 2, SIZE / 2 - 1.5, 0, 2 * Math.PI);
  context.fillStyle = colors.surface;
  context.fill();
  context.lineWidth = 2;
  context.strokeStyle = colors.accent;
  context.stroke();

  // The drawings are 24 units wide.
  const scale = 0.75;
  context.translate(SIZE / 2 - 12 * scale, SIZE / 2 - 12 * scale);
  context.scale(scale, scale);
  context.lineWidth = 2;
  const path = new Path2D(symbolPath(symbol === 'dot' ? undefined : (symbol as PlaceSymbol)));
  context.stroke(path);
  if (symbol === 'dot') {
    context.fillStyle = colors.accent;
    context.fill(path);
  }
  return { data: context.getImageData(0, 0, pixels, pixels), pixelRatio: PIXEL_RATIO };
}
