/**
 * What the editor script and the visual editor know of each other (decision 0037). The visual
 * editor is a file of its own, which loads after the editor script, so this file has only types.
 */
import type { askInDialog } from './form-dialog.js';

export interface PageLink {
  target: string;
  words: string;
}

/** The forms of the editor script, which both ways of writing share. */
export interface VisualForms {
  addReference(): void;
  changeReference(label: string): void;
  /** `old` is the link to change, and `remove` takes it away. Null if the author closed the form. */
  askForPage(words: string, old?: PageLink, remove?: () => void): Promise<PageLink | null>;
  ask: typeof askInDialog;
  /** Null where nobody can add a photo. */
  addPhoto: (() => void) | null;
  /** Tells the author something, below the text. */
  say(message: string): void;
}

export interface VisualOptions {
  /** The text box, whose Markdown is the text of the page. */
  text: HTMLTextAreaElement;
  /** Where the tools and the text go. */
  root: HTMLElement;
  /** Ids of the label of the text, and of what describes it. */
  label: string;
  description: string;
  /** Where the author is in the text box, or null. */
  caret: () => number | null;
  forms: VisualForms;
  /** Aborted if the author chose Markdown before the editor was ready. */
  signal: AbortSignal;
  /**
   * The visual editor can't go on, and the text box has all of the text. `hadFocus` says if the
   * author was in the visual editor.
   */
  leave(reason: 'unreadable' | 'failed', hadFocus: boolean): void;
}

/** What the script of the visual editor exports. */
export interface VisualModule {
  /** Null if the editor can't show this text without changing it, or if nobody wants it anymore. */
  openVisual(options: VisualOptions): Promise<VisualText | null>;
}

/** The visual editor while it's open. */
export interface VisualText {
  /** Takes over another text as one change, which an undo takes back. */
  setText(markdown: string): void;
  /**
   * Puts the mark of a reference at the cursor, and with `words` also the reference itself, at the
   * end of the text. The mark goes after the last words if the author never was in the text, or is
   * in a block of code. Returns where the mark is, or null if there's no place for it.
   */
  addMark(label: string, words?: string): 'cursor' | 'end' | null;
  /** True if `addMark` puts a mark at the cursor, and false if it goes after the last words. */
  isMarkAtCursor(): boolean;
  /** Puts a photo below the paragraph with the cursor. `line` is its Markdown. */
  addPhoto(line: string): void;
  /** Puts the cursor at this place in the Markdown. False if nothing shows there. */
  select(start: number): boolean;
  /** Selects the next mark of a reference, and returns which one it is, from 0. */
  selectMark(label: string): number | null;
  /** True if the author writes in the block with this place. */
  isWritingAt(start: number): boolean;
  focus(): void;
  /** Writes and checks what isn't checked yet, before the form goes away. */
  finish(): void;
  /** Takes the editor off the page. Returns where the author was in the Markdown, if anywhere. */
  close(): number | null;
}
