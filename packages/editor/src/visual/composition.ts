/**
 * Words from an input method or the keyboard of a phone. A change of the document in the middle of
 * them would end them, so what the editor does by itself waits.
 */
import type { Node } from '@milkdown/prose/model';
import type { EditorState, Transaction } from '@milkdown/prose/state';
import { isHistoryTransaction } from '@milkdown/prose/history';
import type { EditorView } from '@milkdown/prose/view';

/** Marks a change that brings a whole text, which is right as it is. */
export const WHOLE_TEXT = 'visual-whole-text';
/** Marks a pause in typing, when what waited can happen. It changes nothing itself. */
export const PAUSE = 'visual-pause';

export function watchComposition() {
  let isComposing = false;
  /** The document before the words that nothing looked at yet. */
  let before: Node | null = null;
  return {
    handleDOMEvents: {
      compositionstart: (view: EditorView) => {
        isComposing = true;
        before ??= view.state.doc;
        return false;
      },
      compositionend: () => {
        isComposing = false;
        return false;
      },
    },
    /** The document before what an author wrote, or null if there's nothing to look at now. */
    writtenSince(all: readonly Transaction[], old: EditorState): Node | null {
      if (all.some((one) => isHistoryTransaction(one) || one.getMeta(WHOLE_TEXT))) {
        before = null;
        return null;
      }
      if (isComposing || !all.some((one) => one.docChanged || one.getMeta(PAUSE))) return null;
      const since = before ?? old.doc;
      before = null;
      return since;
    },
  };
}
