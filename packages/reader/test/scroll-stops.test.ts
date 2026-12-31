import { describe, expect, it } from 'vitest';
import { updateScrollStop } from '../src/scroll-stops.js';

/** A box as wide as a phone, with content of this width. */
function box(scrollWidth: number) {
  return {
    scrollWidth,
    clientWidth: 320,
    tabIndex: 0,
    removeAttribute(name: string) {
      if (name === 'tabindex') this.tabIndex = -1;
    },
  };
}

describe('updateScrollStop', () => {
  it('keeps the stop of a box that scrolls, and takes the others away', () => {
    const [wide, exact] = [box(321), box(320)];
    for (const each of [wide, exact]) updateScrollStop(each, false);
    expect([wide.tabIndex, exact.tabIndex]).toEqual([0, -1]);
  });

  it('gives the stop back to a box that starts to scroll', () => {
    const table = box(320);
    updateScrollStop(table, false);
    table.clientWidth = 280;
    updateScrollStop(table, false);
    expect(table.tabIndex).toBe(0);
  });

  it('leaves the stop of a box that has the focus, until the focus leaves', () => {
    const table = box(320);
    updateScrollStop(table, true);
    expect(table.tabIndex).toBe(0);
    updateScrollStop(table, false);
    expect(table.tabIndex).toBe(-1);
  });
});
