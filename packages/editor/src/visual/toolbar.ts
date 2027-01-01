/**
 * The tools above the visual text, all in view. The stylesheet shows only their icons where the
 * names have no room.
 */
import type { ToolIcon } from './tool-icons.js';
import { toolIcon } from './tool-icons.js';

export interface Tool {
  /** What the button says, and its name. */
  label: string;
  icon: ToolIcon;
  run: () => void;
  /** For a tool that is on or off where the cursor is. */
  isOn?: () => boolean;
  canRun?: () => boolean;
  /** For a tool that only shows in a table, or only outside one. */
  only?: 'in table' | 'outside table';
}

/**
 * The toolbar pattern of ARIA: one stop for Tab, and the arrow keys move between the buttons. A
 * tool that can't run now stays in place, so the focus never gets lost.
 */
export function makeToolbar(
  tools: readonly Tool[],
  isInTable: () => boolean,
): { element: HTMLElement; update: () => void } {
  const element = Object.assign(document.createElement('div'), { className: 'visual-toolbar' });
  const row = Object.assign(document.createElement('div'), { className: 'visual-tools' });
  row.setAttribute('role', 'toolbar');
  row.setAttribute('aria-label', 'Tools for the text');
  element.append(row);
  const buttons = tools.map(({ label, icon, run, isOn }) => {
    const button = Object.assign(document.createElement('button'), {
      type: 'button',
      tabIndex: -1,
    });
    button.append(
      toolIcon(icon),
      Object.assign(document.createElement('span'), { textContent: label }),
    );
    if (isOn) button.setAttribute('aria-pressed', 'false');
    // The text keeps the focus, and a phone its keyboard.
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-disabled') !== 'true') run();
    });
    button.addEventListener('focus', () => setStop(button));
    return button;
  });
  const setStop = (one: HTMLButtonElement | undefined) => {
    for (const button of buttons) button.tabIndex = button === one ? 0 : -1;
  };
  row.append(...buttons);
  setStop(buttons[0]);
  row.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const shown = buttons.filter((button) => !button.hidden);
    const at = shown.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: shown.length - 1 }[event.key];
    if (to === undefined || at < 0) return;
    event.preventDefault();
    shown[(to + shown.length) % shown.length]?.focus();
  });

  const showFor = (inTable: boolean) =>
    tools.forEach(({ only }, i) => {
      const button = buttons[i];
      if (button) button.hidden = only !== undefined && (only === 'in table') !== inTable;
    });

  let measured = '';
  /**
   * Leaves room for the tools of both places, so the text doesn't jump when the cursor goes into a
   * table. A button that only shows its icon says its name when the mouse is on it.
   */
  const measure = () => {
    const size = `${row.clientWidth} ${getComputedStyle(row).fontSize}`;
    if (size === measured) return;
    measured = size;
    row.style.minHeight = '';
    const heights = [true, false].map((inTable) => {
      showFor(inTable);
      return row.offsetHeight;
    });
    row.style.minHeight = `${Math.max(...heights)}px`;
    showFor(isInTable());
    const isIconOnly =
      (buttons.find((one) => !one.hidden)?.querySelector('span')?.offsetWidth ?? 0) <= 1;
    tools.forEach(({ label }, i) => {
      if (isIconOnly) buttons[i]?.setAttribute('title', label);
      else buttons[i]?.removeAttribute('title');
    });
  };
  new ResizeObserver(measure).observe(row);

  const update = () => {
    showFor(isInTable());
    tools.forEach(({ isOn, canRun }, i) => {
      const set = (name: string, value: string) => {
        if (buttons[i]?.getAttribute(name) !== value) buttons[i]?.setAttribute(name, value);
      };
      if (isOn) set('aria-pressed', String(isOn()));
      if (canRun) set('aria-disabled', String(!canRun()));
    });
    const stop = buttons.find((button) => button.tabIndex === 0);
    if (!stop?.hidden) return;
    const hadFocus = stop === document.activeElement;
    const first = buttons.find((button) => !button.hidden);
    setStop(first);
    if (hadFocus) first?.focus();
  };
  return { element, update };
}
