import type { PlaceSymbol } from '@local-gazetteer/core';
import { symbolPath } from '@local-gazetteer/render/symbol-paths';
import type { MapColors } from './colors.js';
import { GROUP_ICON_PREFIX, ICON_PREFIX, PAST_ICON_PREFIX, PLACE_SIZE } from './style.js';

/** The picture has more pixels than the marker, so it stays sharp on a dense screen. */
const PIXEL_RATIO = 3;

export interface MarkerPicture {
  data: ImageData;
  pixelRatio: number;
}

/**
 * Draws the marker with this name: the symbol of a place type in a ring, or in a dashed square for
 * what belongs to the past. The ring of a group is empty, because the map writes the number in it.
 */
export function drawMarker(name: string, colors: MapColors): MarkerPicture | null {
  const isGroup = name.startsWith(GROUP_ICON_PREFIX);
  const isPast = name.startsWith(PAST_ICON_PREFIX);
  if (!isGroup && !isPast && !name.startsWith(ICON_PREFIX)) return null;
  const size = isGroup ? Number(name.slice(GROUP_ICON_PREFIX.length)) : PLACE_SIZE;
  const symbol = name.slice((isPast ? PAST_ICON_PREFIX : ICON_PREFIX).length);
  const color = isPast ? colors.muted : colors.accent;
  const pixels = size * PIXEL_RATIO;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = pixels;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.scale(PIXEL_RATIO, PIXEL_RATIO);
  context.lineCap = context.lineJoin = 'round';

  context.beginPath();
  if (isPast) context.roundRect(2, 2, size - 4, size - 4, 3);
  else context.arc(size / 2, size / 2, size / 2 - 1.5, 0, 2 * Math.PI);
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
  if (!isGroup) drawSymbol(context, symbol, color);
  return { data: context.getImageData(0, 0, pixels, pixels), pixelRatio: PIXEL_RATIO };
}

function drawSymbol(context: CanvasRenderingContext2D, symbol: string, color: string): void {
  // The drawings are 24 units wide.
  const scale = 0.75;
  context.translate(PLACE_SIZE / 2 - 12 * scale, PLACE_SIZE / 2 - 12 * scale);
  context.scale(scale, scale);
  context.lineWidth = 2;
  const path = new Path2D(symbolPath(symbol === 'dot' ? undefined : (symbol as PlaceSymbol)));
  context.stroke(path);
  if (symbol === 'dot') {
    context.fillStyle = color;
    context.fill(path);
  }
}
