/** Where the author writes: in the text box, or in the visual editor while it's open. */
import type { VisualText } from './visual-text.js';

export interface Surface {
  /** The visual editor while it's open. The text box has the same text then, and is hidden. */
  visual: VisualText | null;
  /** True once the author was in the text. A field that nobody used reports its start. */
  wasInText: boolean;
}

export function writingSurface(text: HTMLTextAreaElement | null): Surface {
  const surface: Surface = { visual: null, wasInText: false };
  // Someone can be in the field before the script is there.
  if (text && document.activeElement === text) surface.wasInText = true;
  text?.addEventListener('focus', () => (surface.wasInText = true));
  return surface;
}
