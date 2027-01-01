/** How far the page has to scroll. All numbers count from the top of the window, in pixels. */
export interface Lines {
  top: number;
  bottom: number;
}

/** What stays free above and below the line with the cursor. */
const MARGIN = 8;

/** How far down the page has to scroll until the cursor shows in this area. 0 if it does already. */
export function scrollFor(cursor: Lines, area: Lines): number {
  const [top, bottom] = [area.top + MARGIN, area.bottom - MARGIN];
  const isTooTall = cursor.bottom - cursor.top > bottom - top;
  if (cursor.top < top || (isTooTall && cursor.bottom > bottom)) return cursor.top - top;
  return Math.max(0, cursor.bottom - bottom);
}

/**
 * The same, and also brings the toolbar to the top of what shows. `start` is where the toolbar stands
 * in the page, and `top` is where the screen starts.
 */
export function scrollToStart(start: number, top: number, cursor: Lines, area: Lines): number {
  const first = Math.max(0, start - top);
  const then = { top: cursor.top - first, bottom: cursor.bottom - first };
  return first + scrollFor(then, area);
}
