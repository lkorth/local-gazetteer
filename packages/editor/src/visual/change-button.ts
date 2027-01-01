/**
 * The button next to a selected link or mark. A tap only selects, so that nobody gets a form who
 * wanted to put the cursor there.
 */
import type { EditorState } from '@milkdown/prose/state';
import type { EditorView } from '@milkdown/prose/view';

export type Changeable = 'link' | 'reference';

/** The link to a page or the mark of a reference that is selected, also as a piece of the words. */
export function selectedPiece(state: EditorState, name: string) {
  const { from, to } = state.selection;
  const node = to - from === 1 ? state.doc.nodeAt(from) : null;
  return node?.type.name === name ? { node, pos: from } : null;
}

export function changeButton(
  /** What is at the cursor, and where it ends. */
  find: (state: EditorState) => { kind: Changeable; end: number } | null,
  change: (kind: Changeable) => void,
): { element: HTMLElement; update: (view: EditorView) => void } {
  const element = Object.assign(document.createElement('button'), {
    type: 'button',
    className: 'visual-change',
    hidden: true,
  });
  let kind: Changeable = 'link';
  element.addEventListener('mousedown', (event) => event.preventDefault());
  element.addEventListener('click', () => change(kind));
  const update = (view: EditorView) => {
    const found = find(view.state);
    const hadFocus = element === document.activeElement;
    element.hidden = !found;
    if (!found) {
      if (hadFocus) view.focus();
      return;
    }
    ({ kind } = found);
    const words = kind === 'link' ? 'Change link' : 'Change reference';
    if (element.textContent !== words) element.textContent = words;
    const holder = element.offsetParent?.getBoundingClientRect();
    if (!holder) return;
    const { bottom, left } = view.coordsAtPos(found.end, -1);
    element.style.top = `${bottom - holder.top + 6}px`;
    const room = holder.width - element.offsetWidth;
    element.style.left = `${Math.max(0, Math.min(left - holder.left, room))}px`;
  };
  return { element, update };
}
