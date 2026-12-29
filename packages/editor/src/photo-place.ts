/**
 * Where the line of a photo goes in a text, and what to insert there. The line becomes a paragraph
 * of its own, because a photo in the middle of a sentence would split it. `caret` is null if the
 * author never was in the text: the photo then goes to its end.
 */
export function placePhoto(
  text: string,
  caret: number | null,
  line: string,
): { at: number; insert: string } {
  const at = caret === null ? text.length : endOfLine(text, caret);
  const before = text.slice(0, at);
  const after = text.slice(at);
  const start = before.trim() ? '\n'.repeat(missing(/\n*$/.exec(before)?.[0].length)) : '';
  const end = after.trim() ? '\n'.repeat(missing(/^\n*/.exec(after)?.[0].length)) : '';
  return { at, insert: `${start}${line}${end}` };
}

/** The address of the photo in its line for a page, or null if there is none. */
export function addressInLine(line: string): string | null {
  return /\((\/media\/[0-9a-f]{32})\)$/.exec(line)?.[1] ?? null;
}

/** How many line breaks a blank line still needs. */
const missing = (breaks = 0) => Math.max(0, 2 - breaks);

/** The caret itself at the start of a line, or else the end of its line. */
function endOfLine(text: string, caret: number): number {
  if (caret === 0 || text[caret - 1] === '\n') return caret;
  const end = text.indexOf('\n', caret);
  return end < 0 ? text.length : end;
}
