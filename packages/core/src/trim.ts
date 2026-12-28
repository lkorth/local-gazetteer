/**
 * The text without the run of `char` at its end. Use this and not a pattern such as `/-+$/`
 * on input from outside: the pattern tries again from every character of a run that is not
 * at the end, so its time grows with the square of the length of the run.
 */
export function trimEndOf(text: string, char: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === char) end--;
  return text.slice(0, end);
}
