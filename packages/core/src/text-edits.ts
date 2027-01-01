/** Changes to the text of a page that the editor makes for its author. */
/** `text` takes the place of what is between `start` and `end`. */
export interface Edit {
  start: number;
  end: number;
  text: string;
}

/** Applies edits that don't overlap. */
export function applyEdits(text: string, edits: readonly Edit[]): string {
  return [...edits]
    .sort((a, b) => b.start - a.start || b.end - a.end)
    .reduce(
      (all, { start, end, text: words }) => all.slice(0, start) + words + all.slice(end),
      text,
    );
}

/** One edit that does the same as several, so the browser can undo it in one step. */
export function asOneEdit(text: string, edits: readonly Edit[]): Edit {
  const start = Math.min(...edits.map((edit) => edit.start));
  const end = Math.max(...edits.map((edit) => edit.end));
  const moved = edits.map((edit) => ({
    ...edit,
    start: edit.start - start,
    end: edit.end - start,
  }));
  return { start, end, text: applyEdits(text.slice(start, end), moved) };
}
