/**
 * One line without the invisible characters that can turn the text around it. They go first, because
 * the spaces on both sides of one then become a single space, and a second call changes nothing.
 */
export function oneLine(value: string): string {
  return value
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .trim();
}
