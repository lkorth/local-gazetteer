/**
 * Passkeys on the sign-in page, the account page and the page that offers one (decision 0019). The
 * pages work without this script. On the page of a sign-in link, it only tells the server that this
 * browser knows passkeys, so that the offer comes next. On the others, it shows the forms with
 * `data-passkey` in such a browser. When someone sends one, it:
 *
 * 1. asks `data-options` for a challenge, with the fields of the form
 * 2. lets the browser use or make a passkey
 * 3. puts the answer in the field `credential` and sends the form, so that the server answers
 *    with a page, as for any other form
 *
 * Unit tests cover messages.ts. The end-to-end tests cover this file.
 */
import {
  WebAuthnAbortService,
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import type { Ceremony } from './messages.js';
import { problemMessage, readOptions } from './messages.js';

/** After this, the page is still here, so someone stopped it from loading the next one. */
const LEAVING_MS = 10_000;

async function askBrowser(
  form: HTMLFormElement,
  ceremony: Ceremony,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetch(form.dataset.options ?? '', {
    method: 'POST',
    body: new URLSearchParams(new FormData(form) as unknown as Record<string, string>),
    signal,
  });
  return ceremony === 'add'
    ? startRegistration({ optionsJSON: await readOptions(response) })
    : startAuthentication({ optionsJSON: await readOptions(response) });
}

function setUp(form: HTMLFormElement): void {
  const ceremony: Ceremony = form.dataset.passkey === 'add' ? 'add' : 'sign-in';
  const message = form.querySelector<HTMLElement>('[role=alert]');
  const credential = form.elements.namedItem('credential') as HTMLInputElement | null;
  if (!message || !credential) return;
  /** From a click until it failed or the page is gone. */
  let current: AbortController | null = null;

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (current) return;
    const mine = (current = new AbortController());
    message.hidden = true;
    // The browser fills it again when someone comes back to the page.
    credential.value = '';
    askBrowser(form, ceremony, mine.signal)
      .then((answer) => {
        if (current !== mine) return;
        credential.value = JSON.stringify(answer);
        // Unlike `requestSubmit`, this sends no `submit` event.
        form.submit();
        setTimeout(() => {
          if (current === mine) current = null;
        }, LEAVING_MS);
      })
      .catch((error: unknown) => {
        if (current !== mine) return;
        current = null;
        const text = document.createElement('p');
        text.textContent = problemMessage(error, ceremony);
        message.replaceChildren(text);
        message.hidden = false;
      });
  });

  // The browser can keep the page for the back button. When it returns, no dialog may open for a
  // click from before, and the button has to work.
  window.addEventListener('pagehide', () => {
    current?.abort();
    current = null;
    WebAuthnAbortService.cancelCeremony();
  });
  form.hidden = false;
}

// Browsers have this only on a secure page, so not at the network address of a server.
if (browserSupportsWebAuthn()) {
  for (const missing of document.querySelectorAll<HTMLElement>('[data-passkey-missing]'))
    missing.hidden = true;
  for (const field of document.querySelectorAll<HTMLInputElement>('[data-passkey-support]'))
    field.value = 'yes';
  for (const form of document.querySelectorAll<HTMLFormElement>('form[data-passkey]')) setUp(form);
}
