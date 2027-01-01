/**
 * A small form in a dialog. It stands next to the editor, because a form can't be inside another
 * one. Escape and "Cancel" close it, and the focus goes back to where it was.
 */
export interface DialogField<Name extends string> {
  name: Name;
  label: string;
  hint?: string;
  value: string;
  /** For text of more than one line. */
  lines?: number;
  inputMode?: 'url';
  /** Adds help to the field, such as suggestions. */
  setUp?: (field: HTMLInputElement | HTMLTextAreaElement) => void;
}

export interface DialogForm<Name extends string> {
  title: string;
  /** What someone should know before they fill in the form. */
  intro?: string | undefined;
  fields: DialogField<Name>[];
  submit: string;
  /** What is wrong with the answers, by field. Null if nothing is. */
  check: (values: Record<Name, string>) => Partial<Record<Name, string>> | null;
  /** A button that takes away what the form is about, and closes it. */
  remove?: { label: string; run: () => void };
}

let dialogs = 0;

/** The answers, or null if the author closed the form. */
export function askInDialog<Name extends string>(
  options: DialogForm<Name>,
): Promise<Record<Name, string> | null> {
  const id = `text-dialog-${++dialogs}`;
  const from = document.activeElement;
  const scrolled = window.scrollY;
  const dialog = document.createElement('dialog');
  dialog.className = 'text-dialog';
  dialog.setAttribute('aria-labelledby', id);
  const form = document.createElement('form');
  form.noValidate = true;
  const inputs = options.fields.map((field) => {
    const holder = Object.assign(document.createElement('div'), { className: 'field' });
    const input = document.createElement(field.lines ? 'textarea' : 'input');
    input.id = `${id}-${field.name}`;
    input.value = field.value;
    if (input instanceof HTMLTextAreaElement && field.lines) input.rows = field.lines;
    if (field.inputMode) {
      input.inputMode = field.inputMode;
      input.autocapitalize = 'none';
      input.spellcheck = false;
    }
    holder.append(
      Object.assign(document.createElement('label'), {
        htmlFor: input.id,
        textContent: field.label,
      }),
    );
    let hint = '';
    if (field.hint) {
      hint = `${input.id}-hint`;
      const words = { id: hint, className: 'hint', textContent: field.hint };
      holder.append(Object.assign(document.createElement('p'), words));
      input.setAttribute('aria-describedby', hint);
    }
    // A list of suggestions opens below this box, so the label and the hint stay where they are.
    const box = document.createElement('div');
    box.append(input);
    holder.append(box);
    form.append(holder);
    return { field, input, holder, hint };
  });
  const actions = Object.assign(document.createElement('div'), { className: 'form-actions' });
  const submit = Object.assign(document.createElement('button'), {
    type: 'submit',
    className: 'button-primary',
    textContent: options.submit,
  });
  const cancel = Object.assign(document.createElement('button'), {
    type: 'button',
    textContent: 'Cancel',
  });
  actions.append(submit, cancel);
  let isRemoved = false;
  if (options.remove) {
    const remove = Object.assign(document.createElement('button'), {
      type: 'button',
      textContent: options.remove.label,
    });
    remove.addEventListener('click', () => {
      isRemoved = true;
      dialog.close();
    });
    actions.append(remove);
  }
  form.append(actions);
  const title = Object.assign(document.createElement('h2'), { id, textContent: options.title });
  dialog.append(title, form);
  if (options.intro) {
    const words = { id: `${id}-intro`, className: 'hint', textContent: options.intro };
    title.after(Object.assign(document.createElement('p'), words));
    dialog.setAttribute('aria-describedby', words.id);
  }
  document.body.append(dialog);
  for (const { field, input } of inputs) field.setUp?.(input);

  return new Promise((resolve) => {
    let answer: Record<Name, string> | null = null;
    cancel.addEventListener('click', () => dialog.close());
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const values = Object.fromEntries(
        inputs.map(({ field, input }) => [field.name, input.value]),
      ) as Record<Name, string>;
      const problems = options.check(values);
      for (const { field, input, holder, hint } of inputs) {
        holder.querySelector('.field-problem')?.remove();
        const words = problems?.[field.name];
        const problem = `${input.id}-problem`;
        input.toggleAttribute('aria-invalid', Boolean(words));
        const describedBy = [words && problem, hint].filter(Boolean).join(' ');
        if (describedBy) input.setAttribute('aria-describedby', describedBy);
        else input.removeAttribute('aria-describedby');
        if (words) {
          const note = { id: problem, className: 'field-problem', textContent: words };
          const line = Object.assign(document.createElement('p'), note);
          // The focus doesn't move to a field that has it, so nothing would read the problem.
          if (input === document.activeElement) line.setAttribute('role', 'alert');
          holder.append(line);
        }
      }
      // The focus reads the words of the problem, which describe the field.
      const wrong = inputs.find(({ field }) => problems?.[field.name]);
      if (wrong) return wrong.input.focus();
      answer = values;
      dialog.close();
    });
    // Escape that only closed a list of suggestions keeps the form open, also in browsers that
    // close a dialog after any Escape.
    let closedList = false;
    dialog.addEventListener('keydown', (event) => {
      closedList = event.key === 'Escape' && event.defaultPrevented;
    });
    dialog.addEventListener('cancel', (event) => {
      if (closedList) event.preventDefault();
      closedList = false;
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      // The author sees the same place as before, also if the keyboard of a phone moved the page.
      if (from instanceof HTMLElement) from.focus({ preventScroll: true });
      if (Math.abs(window.scrollY - scrolled) > 1)
        window.scrollTo({ top: scrolled, behavior: 'instant' });
      if (isRemoved) options.remove?.run();
      resolve(answer);
    });
    dialog.showModal();
    inputs[0]?.input.focus();
  });
}
