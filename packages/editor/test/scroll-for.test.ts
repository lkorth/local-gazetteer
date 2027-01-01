import { describe, expect, it } from 'vitest';
import { scrollFor, scrollToStart } from '../src/visual/scroll-for.js';

/** Below a toolbar of 100 pixels, and above a keyboard. */
const AREA = { top: 100, bottom: 400 };

describe('scrolling to the cursor', () => {
  it.each([
    ['shows already', 200, 224, 0],
    ['is under the toolbar', 80, 104, -28],
    ['is above the screen', -500, -476, -608],
    ['is under the keyboard', 390, 414, 22],
    ['is a photo that is too tall, and its top shows', 120, 620, 12],
    ['is a photo that is too tall, and its top is under the toolbar', -50, 450, -158],
  ])('if it %s', (_, top, bottom, distance) => {
    expect(scrollFor({ top, bottom }, AREA)).toBe(distance);
  });

  it('brings the toolbar to the top too, and then goes only as far as the cursor needs', () => {
    // Early in the text, the toolbar decides.
    expect(scrollToStart(300, 0, { top: 420, bottom: 444 }, AREA)).toBe(300);
    // Far down, the cursor does.
    expect(scrollToStart(300, 0, { top: 900, bottom: 924 }, AREA)).toBe(532);
    // The toolbar is there already.
    expect(scrollToStart(-800, 0, { top: 200, bottom: 224 }, AREA)).toBe(0);
    // The screen stands lower on the page than the window.
    expect(scrollToStart(300, 60, { top: 420, bottom: 444 }, { top: 160, bottom: 400 })).toBe(240);
  });
});
