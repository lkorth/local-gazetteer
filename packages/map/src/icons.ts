import type { PlaceSymbol } from '@local-gazetteer/core';
import { symbolPath } from '@local-gazetteer/render/symbol-paths';
import type { MapColors } from './colors.js';
import { ICON_PREFIX, PAST_ICON_PREFIX } from './style.js';

/** The width of a marker on the page, in CSS pixels. */
const SIZE = 30;
/** The picture has more pixels than the marker, so it stays sharp on a dense screen. */
const PIXEL_RATIO = 3;

export interface MarkerPicture {
  data: ImageData;
  pixelRatio: number;
}

/**
 * Draws the marker with this name: the symbol of a place type in a ring, or in a dashed square for
 * what belongs to the past.
 */
export function drawMarker(name: string, colors: MapColors): MarkerPicture | null {
  const isPast = name.startsWith(PAST_ICON_PREFIX);
  if (!isPast && !name.startsWith(ICON_PREFIX)) return null;
  const symbol = name.slice((isPast ? PAST_ICON_PREFIX : ICON_PREFIX).length);
  const color = isPast ? colors.muted : colors.accent;
  const pixels = SIZE * PIXEL_RATIO;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = pixels;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.scale(PIXEL_RATIO, PIXEL_RATIO);
  context.lineCap = context.lineJoin = 'round';

  context.beginPath();
  if (isPast) context.roundRect(2, 2, SIZE - 4, SIZE - 4, 3);
  else context.arc(SIZE / 2, SIZE / 2, SIZE / 2 - 1.5, 0, 2 * Math.PI);
  context.fillStyle = colors.surface;
  context.fill();
  context.lineWidth = 2;
  context.strokeStyle = color;
  if (isPast) {
    context.lineCap = 'butt';
    context.setLineDash([4, 2.5]);
  }
  context.stroke();
  context.setLineDash([]);
  context.lineCap = 'round';

  // The drawings are 24 units wide.
  const scale = 0.75;
  context.translate(SIZE / 2 - 12 * scale, SIZE / 2 - 12 * scale);
  context.scale(scale, scale);
  context.lineWidth = 2;
  const path = new Path2D(symbolPath(symbol === 'dot' ? undefined : (symbol as PlaceSymbol)));
  context.stroke(path);
  if (symbol === 'dot') {
    context.fillStyle = color;
    context.fill(path);
  }
  return { data: context.getImageData(0, 0, pixels, pixels), pixelRatio: PIXEL_RATIO };
}
