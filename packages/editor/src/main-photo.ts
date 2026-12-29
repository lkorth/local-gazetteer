/**
 * The choice of the main photo (decision 0026). The form has a radio button for each photo that the
 * server knows of. The script adds one for a photo that someone sends while the editor is open, and
 * for one that only the draft has, so neither needs a preview first.
 */
import { MAIN_PHOTO, PASTED_MAIN_PHOTO } from './drafts.js';

export interface MainPhotoChoice {
  /** The values of the radio buttons. */
  offered: () => string[];
  /** Adds a radio button if there is none for this address. */
  offer: (address: string, description: string) => void;
  /** Changes only the radio buttons. */
  check: (address: string) => void;
  /** Makes it the main photo, whatever the field says. */
  use: (address: string) => void;
}

export function mainPhotoChoice(editor: HTMLFormElement): MainPhotoChoice | null {
  const choice = editor.querySelector<HTMLElement>('.main-photo-choice');
  const pasted = editor.querySelector<HTMLInputElement>(`input[name="${PASTED_MAIN_PHOTO}"]`);
  if (!choice || !pasted) return null;
  const options = () => [
    ...choice.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${MAIN_PHOTO}"]`),
  ];
  // The field wins over the radio buttons, so a press on one of them empties it. A button that is
  // checked already has no `change`, and with the space bar no `click` either.
  const emptyField = () => {
    if (!pasted.value) return;
    pasted.value = '';
    pasted.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const isRadio = (target: EventTarget | null) =>
    target instanceof HTMLInputElement && target.type === 'radio';
  choice.addEventListener('click', ({ target }) => {
    if (isRadio(target)) emptyField();
  });
  choice.addEventListener('keydown', ({ key, target }) => {
    if (key === ' ' && isRadio(target)) emptyField();
  });
  const check = (address: string) => {
    for (const option of options()) if (option.value === address) option.checked = true;
  };
  return {
    offered: () => options().map(({ value }) => value),
    offer: (address, description) => {
      if (options().some(({ value }) => value === address)) return;
      const option = document.createElement('input');
      Object.assign(option, { type: 'radio', name: MAIN_PHOTO, value: address });
      const label = document.createElement('label');
      label.className = 'check';
      const words = document.createElement('span');
      words.textContent = description;
      label.append(option, ' ', words);
      options().at(-1)?.closest('label')?.after(label);
    },
    check,
    use: (address) => {
      check(address);
      emptyField();
      choice.dispatchEvent(new Event('input', { bubbles: true }));
    },
  };
}
