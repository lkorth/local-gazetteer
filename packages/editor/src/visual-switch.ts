/**
 * The choice between the visual editor and Markdown (decision 0037). The visual editor opens by
 * itself, unless the browser remembers that someone chose Markdown. It's a file of its own, and
 * until it's ready, and whenever it fails, the text box is there with all of the text.
 */
import type { Surface } from './surface.js';
import type { VisualForms, VisualModule, VisualText } from './visual-text.js';

const KEY = 'gazetteer:writing';

/** Most people never chose the visual editor, so they only read about it if it takes this long. */
const SLOW_MS = 1000;

// Many people who read these know neither the visual editor nor Markdown by name.
const LOADING = 'Opening the visual editor…';
const READY = 'The visual editor is ready. Press “Visual” to use it.';
const NOT_LOADED =
  'The visual editor didn’t load, so your text shows in Markdown. You can write here, or press “Visual” to try again.';
const FAILED =
  'The visual editor stopped working, so your text shows in Markdown now. It’s all here, and you can go on writing.';
const UNREADABLE =
  'The visual editor can’t show something in this text without changing it, so the text shows in Markdown. You can write here.';

/** True if someone chose Markdown in this browser. */
function isMarkdownChosen(): boolean {
  try {
    return window.localStorage.getItem(KEY) === 'markdown';
  } catch {
    return false;
  }
}

function remember(isVisual: boolean): void {
  try {
    if (isVisual) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, 'markdown');
  } catch {
    // The choice then lasts as long as the page.
  }
}

/** Changes the page, and scrolls so that the field that someone is in stays where they see it. */
function keepPlace(change: () => void): void {
  const field = document.activeElement as HTMLElement | null;
  const before = field?.getBoundingClientRect();
  change();
  if (!field || !before || field.hidden) return;
  if (before.bottom <= 0 || before.top >= window.innerHeight) return;
  const top = field.getBoundingClientRect().top - before.top;
  if (top) window.scrollBy({ top, behavior: 'instant' });
}

export function addVisualSwitch(form: HTMLFormElement, surface: Surface, forms: VisualForms): void {
  const script = form.dataset.visual;
  const text = form.querySelector<HTMLTextAreaElement>('textarea[name="body"]');
  const field = text?.parentElement;
  const label = field?.querySelector('label');
  if (!script || !text || !field || !label) return;
  label.id ||= `${text.id}-label`;

  const choices = Object.assign(document.createElement('div'), { className: 'text-modes' });
  choices.setAttribute('role', 'group');
  choices.setAttribute('aria-label', 'How to write');
  const newChoice = (words: string) => {
    const button = Object.assign(document.createElement('button'), {
      type: 'button',
      textContent: words,
    });
    choices.append(button);
    return button;
  };
  const visualButton = newChoice('Visual');
  const markdownButton = newChoice('Markdown');
  const status = Object.assign(document.createElement('div'), { className: 'text-status' });
  status.setAttribute('role', 'status');
  const root = Object.assign(document.createElement('div'), { className: 'visual', hidden: true });
  const hint = document.getElementById(`${text.id}-hint`);
  // Above the hint, which comes and goes, so that the buttons stay in one place.
  (hint ?? text).before(choices, status);
  text.before(root);

  const say = (words: string) =>
    status.replaceChildren(
      ...(words ? [Object.assign(document.createElement('p'), { textContent: words })] : []),
    );
  const show = () => {
    const isVisual = surface.visual !== null;
    visualButton.setAttribute('aria-pressed', String(isVisual));
    markdownButton.setAttribute('aria-pressed', String(!isVisual));
    root.hidden = !isVisual;
    text.hidden = isVisual;
    // It explains the signs of Markdown.
    if (hint) hint.hidden = isVisual;
  };
  show();

  /** The editor that is about to open. Aborted once the author chose something else. */
  let opening: AbortController | null = null;
  /** True if the author asked for the visual editor on this page. */
  let isPressed = false;
  /** Nobody who already writes in the text box loses it in the middle of a word. */
  const isWriting = () =>
    !isPressed && document.activeElement === text && text.value !== text.defaultValue;
  const open = async () => {
    if (surface.visual || opening) return;
    const mine = (opening = new AbortController());
    const { signal } = mine;
    const tell = () => !signal.aborted && keepPlace(() => say(LOADING));
    const slow = window.setTimeout(tell, isPressed ? 0 : SLOW_MS);
    let visual: VisualText | null = null;
    let problem = '';
    try {
      const { openVisual } = (await import(script)) as VisualModule;
      if (signal.aborted) return;
      if (isWriting()) problem = READY;
      else {
        // The editor needs its width to place things. It moves nothing until it's done.
        Object.assign(root.style, { position: 'absolute', width: `${field.clientWidth}px` });
        root.hidden = false;
        visual = await openVisual({
          text,
          root,
          label: label.id,
          description: (text.getAttribute('aria-describedby') ?? '')
            .split(' ')
            .filter((id) => id && id !== hint?.id)
            .join(' '),
          caret: () => (surface.wasInText ? text.selectionEnd : null),
          forms,
          signal,
          leave: (reason, hadFocus) => {
            problem = reason === 'failed' ? FAILED : UNREADABLE;
            if (signal.aborted) return;
            surface.visual = null;
            show();
            say(problem);
            if (hadFocus) text.focus();
          },
        });
        if (!visual) problem ||= UNREADABLE;
        else if (isWriting()) {
          visual.close();
          problem = READY;
        }
      }
    } catch (error) {
      console.error(error);
      if (signal.aborted) return;
      root.replaceChildren();
      problem = NOT_LOADED;
    } finally {
      window.clearTimeout(slow);
      if (opening === mine) opening = null;
    }
    if (signal.aborted) return;
    const wasWriting = isPressed ? surface.wasInText : document.activeElement === text;
    keepPlace(() => {
      root.removeAttribute('style');
      surface.visual = problem ? null : visual;
      show();
      say(problem);
    });
    if (visual && !problem && wasWriting) visual.focus();
  };
  const close = () => {
    opening?.abort();
    opening = null;
    isPressed = false;
    const { visual } = surface;
    surface.visual = null;
    const caret = visual?.close() ?? null;
    say('');
    show();
    if (caret === null) return;
    surface.wasInText = true;
    text.setSelectionRange(caret, caret);
    text.focus();
  };
  visualButton.addEventListener('click', () => {
    remember(true);
    isPressed = true;
    if (opening) say(LOADING);
    else void open();
  });
  markdownButton.addEventListener('click', () => {
    remember(false);
    close();
  });

  // Before the drafts read the text, and before the browser sends it.
  form.addEventListener('submit', () => surface.visual?.finish(), { capture: true });
  // The label and the list of problems lead to the text box, which is hidden.
  document.addEventListener('click', (event) => {
    const { visual } = surface;
    if (!visual || !(event.target instanceof Element)) return;
    const link = event.target.closest('a[href], label');
    const isForText =
      link === label || (link instanceof HTMLAnchorElement && link.hash === `#${text.id}`);
    if (!isForText) return;
    event.preventDefault();
    root.scrollIntoView({ block: 'nearest' });
    visual.focus();
  });
  if (!isMarkdownChosen()) void open();
}
