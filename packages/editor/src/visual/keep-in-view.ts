/**
 * Keeps the toolbar and the line with the cursor where the author sees them (decision 0037). The
 * keyboard of a phone covers a part of the page, and the page can stand higher than the screen
 * then. Only `visualViewport` knows what still shows.
 */
import { NodeSelection } from '@milkdown/prose/state';
import type { EditorView } from '@milkdown/prose/view';
import type { Lines } from './scroll-for.js';
import { scrollFor, scrollToStart } from './scroll-for.js';

/** The text needs this much room below the toolbar, or the toolbar doesn't stay on the screen. */
const LEAST_ROOM = 80;
/** The selection comes a moment after the focus. */
const START_MS = 50;
/** The screen is at rest if nothing moved for this long. */
const REST_MS = 120;
/** A keyboard is open by then. */
const FOLLOW_MS = 1500;
/** More than the address bar of a browser takes, and less than any keyboard. */
const KEYBOARD_HEIGHT = 120;

export function keepInView({
  view,
  root,
  bar,
  signal,
}: {
  view: EditorView;
  /** Starts with the toolbar. */
  root: HTMLElement;
  bar: HTMLElement;
  signal: AbortSignal;
}): { showCursor: () => void } {
  const screen = window.visualViewport;
  /** Someone who zooms in moves the screen over the page, and the toolbar stays where it is. */
  const isZoomed = () => (screen?.scale ?? 1) > 1.05;
  const shown = (): Lines => {
    const top = screen?.offsetTop ?? 0;
    return { top, bottom: top + (screen?.height ?? window.innerHeight) };
  };

  /** How much of the top of the window the toolbar takes. */
  let covered = 0;
  const place = () => {
    const { top, bottom } = shown();
    const height = bar.offsetHeight;
    const hasRoom = isZoomed() || bottom - top - height >= LEAST_ROOM;
    const from = isZoomed() ? 0 : top;
    bar.toggleAttribute('data-loose', !hasRoom);
    bar.style.top = `${from}px`;
    covered = hasRoom ? from + height : 0;
  };

  /** Where the text shows: below the toolbar, and above the keyboard and the bar at the bottom. */
  const area = (): Lines => {
    const { top, bottom } = shown();
    const offline = document.querySelector('.offline-bar')?.getBoundingClientRect();
    return {
      top: Math.max(top, covered),
      bottom: offline?.height ? Math.min(bottom, offline.top) : bottom,
    };
  };
  const cursor = () => {
    const { selection } = view.state;
    const node = selection instanceof NodeSelection && view.nodeDOM(selection.from);
    return node instanceof Element
      ? node.getBoundingClientRect()
      : view.coordsAtPos(selection.head, 1);
  };

  /** Scrolls the boxes around the cursor sideways, such as a wide table. */
  const scrollBoxes = () => {
    const { node } = view.domAtPos(view.state.selection.head);
    let box = node instanceof Element ? node : node.parentElement;
    for (; box && box !== view.dom; box = box.parentElement) {
      if (box.scrollWidth <= box.clientWidth) continue;
      const { left, right } = box.getBoundingClientRect();
      const at = cursor();
      if (at.left < left + 5) box.scrollLeft += at.left - left - 5;
      else if (at.right > right - 5)
        box.scrollLeft += Math.min(at.right - right + 5, at.left - left - 5);
    }
  };
  const showCursor = () => {
    if (!view.hasFocus()) return;
    scrollBoxes();
    const distance = scrollFor(cursor(), area());
    if (distance) window.scrollBy({ top: distance, behavior: 'instant' });
  };

  let rest: number | undefined;
  let followUntil = 0;
  const leaveAlone = () => {
    followUntil = 0;
    window.clearTimeout(rest);
  };
  let isPressed = false;
  /** Brings the toolbar to the top of the screen, and the cursor below it. */
  const snap = () => {
    if (!view.hasFocus() || isZoomed()) return;
    // A long press that selects words must not lose its place.
    if (isPressed) {
      rest = window.setTimeout(snap, REST_MS);
      return;
    }
    place();
    const { top } = root.getBoundingClientRect();
    const distance = scrollToStart(top, shown().top, cursor(), area());
    if (Math.abs(distance) < 1) return;
    const isCalm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollBy({ top: distance, behavior: isCalm ? 'instant' : 'smooth' });
  };
  /** Snaps now, and again once the keyboard is open and the browser has scrolled by itself. */
  const follow = () => {
    // A wide screen with a mouse has room for everything.
    if (!window.matchMedia('(pointer: coarse), (max-width: 40rem)').matches) return;
    followUntil = Date.now() + FOLLOW_MS;
    window.clearTimeout(rest);
    rest = window.setTimeout(snap, START_MS);
  };
  const moved = () => {
    if (Date.now() > followUntil) return;
    window.clearTimeout(rest);
    rest = window.setTimeout(snap, REST_MS);
  };

  let height = shown().bottom - shown().top;
  const onResize = () => {
    const before = height;
    height = shown().bottom - shown().top;
    place();
    // A keyboard that was closed can open again without a new focus.
    if (view.hasFocus() && before - height > KEYBOARD_HEIGHT && Date.now() > followUntil) follow();
    moved();
  };
  const on = { signal, passive: true };
  screen?.addEventListener('resize', onResize, on);
  screen?.addEventListener(
    'scroll',
    () => {
      place();
      moved();
    },
    on,
  );
  window.addEventListener('resize', onResize, on);
  window.addEventListener('scroll', moved, on);
  const early = { ...on, capture: true };
  window.addEventListener(
    'pointerdown',
    ({ target }) => {
      isPressed = true;
      // A second tap in the text selects a word, and the keyboard still opens.
      if (!view.dom.contains(target as HTMLElement)) leaveAlone();
    },
    early,
  );
  window.addEventListener('pointerup', () => (isPressed = false), early);
  // Whoever scrolls by hand wants to see something else. A finger that scrolls cancels its tap.
  window.addEventListener('wheel', leaveAlone, early);
  window.addEventListener(
    'pointercancel',
    () => {
      isPressed = false;
      leaveAlone();
    },
    early,
  );
  view.dom.addEventListener('focus', follow, on);
  view.dom.addEventListener('blur', leaveAlone, on);
  const sizes = new ResizeObserver(place);
  sizes.observe(bar);
  signal.addEventListener('abort', () => {
    leaveAlone();
    sizes.disconnect();
  });
  place();
  return { showCursor };
}
