/**
 * The script that a page with a map loads. The library that draws the map is large, so this
 * script loads it only for a reader who can use it, and only when the map is near the screen.
 * Everyone else keeps what the page already has (decision 0013).
 */

import type * as MapLibrary from './map.js';

/** Set by the build. */
declare const MAP_LIBRARY_URL: string;

const section = document.querySelector<HTMLElement>('[data-map]');
if (section) {
  if (canDraw() && !savesData()) whenNear(section, () => void start(section));
  else giveUp();
}

async function start(section: HTMLElement): Promise<void> {
  try {
    const { drawMap } = (await import(MAP_LIBRARY_URL)) as typeof MapLibrary;
    drawMap(section);
  } catch (error) {
    console.warn('The map could not start.', error);
    giveUp();
  }
}

/**
 * What has no use without the map leaves the page. The map of the home page stays, because it has
 * a text below it. A page has one map at most.
 */
function giveUp(): void {
  for (const element of document.querySelectorAll('[data-map-optional]'))
    element.setAttribute('hidden', '');
}

/** On a phone, the map of a place is below the text, which many readers never pass. */
function whenNear(element: HTMLElement, action: () => void): void {
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      action();
    },
    { rootMargin: '300px' },
  );
  observer.observe(element);
}

function canDraw(): boolean {
  const context = document.createElement('canvas').getContext('webgl2');
  // Browsers allow only a few contexts at a time, so give this one back.
  context?.getExtension('WEBGL_lose_context')?.loseContext();
  return context !== null;
}

/** The reader asked the browser to use less data. Only some browsers tell. */
function savesData(): boolean {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
  return connection?.saveData === true;
}
