/**
 * A table or a block of code has a Tab stop in the HTML, so that the keyboard can scroll it
 * without this script too: Safari gives it none by itself. A box that doesn't scroll needs no
 * stop, so the script takes it away, and gives it back when the box gets too narrow.
 */
export function updateScrollStop(
  box: Pick<HTMLElement, 'scrollWidth' | 'clientWidth' | 'tabIndex' | 'removeAttribute'>,
  hasFocus: boolean,
): void {
  if (box.scrollWidth > box.clientWidth) box.tabIndex = 0;
  // A box with the focus keeps it.
  else if (!hasFocus) box.removeAttribute('tabindex');
}
