import type { Passkey } from '@local-gazetteer/core';
import { DEFAULT_PASSKEY_NAME, MAX_PASSKEYS, MAX_PASSKEY_NAME_LENGTH } from '@local-gazetteer/core';
import type { AppContext, Problem } from './app-layout.js';
import { appLayout, csrfField, errorList, fieldState, tieProblems } from './app-layout.js';
import type { RenderContext } from './context.js';
import { formatDate } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';

/**
 * The passkey parts of the sign-in and account pages, the offer after a sign-in with a link, and
 * the page of one passkey (decision 0019). A form with `data-passkey` needs the browser, so it
 * stays hidden until the script from `packages/passkeys` finds that the browser knows passkeys. The
 * script gets a challenge from `data-options`, asks the browser, and sends the form with the answer
 * in `credential`.
 */

export const PASSKEYS_PATH = '/account/passkeys';
export const PASSKEY_SIGN_IN_PATH = '/login/passkey';
export const PASSKEY_OFFER_PATH = '/account/passkey-offer';

/** The words of the problems with a name, for `tieProblems`. */
export const PASSKEY_RULES = { 'f-passkey-name': /^the name of a passkey / };

/** The passkeys of the account, for the account page. */
export interface AccountPasskeys {
  list: readonly Passkey[];
  /** The host name that a passkey needs to work here. */
  relyingPartyId: string;
}

export interface PasskeyView {
  passkey: Passkey;
  relyingPartyId: string | null;
  /** The name that its owner typed, after a problem with it. */
  typedName?: string;
  errors?: readonly string[];
}

export interface PasskeyOfferView {
  /** Where the person goes after the answer. */
  next: string;
  errors?: readonly string[];
}

/** The script, for the pages with one of the forms. */
export function passkeyScripts(ctx: RenderContext): string[] {
  return ctx.assets.passkeyScript ? [ctx.assets.passkeyScript] : [];
}

export function passkeySignInForm(next: string): RawHtml {
  return html`<form class="form form--other-way" method="post" action="${PASSKEY_SIGN_IN_PATH}" data-passkey="sign-in" data-options="${PASSKEY_SIGN_IN_PATH}/options" hidden>
<h2>Already added a passkey?</h2>
<p>Sign in with your fingerprint, your face or the PIN of your device.</p>
${browserAnswer()}
<input type="hidden" name="next" value="${next}">
<div class="form-actions"><button class="button-secondary" type="submit">Sign in with a passkey</button></div>
</form>`;
}

/** A part of the section about the account and signing in. */
export function passkeySection(
  ctx: AppContext,
  { list, relyingPartyId }: AccountPasskeys,
  problems: readonly Problem[],
  newName = '',
): RawHtml {
  return html`<section id="passkeys">
<h3>Passkeys</h3>
<p>A passkey signs you in with your fingerprint, your face or the PIN of your device. The link by email always works too.</p>
${list.length ? html`<p>Select a passkey to rename or remove it.</p>\n<ul class="entry-list">${list.map((p) => html`<li id="passkey-${p.id}"><div class="entry-row"><a class="entry-link" href="${passkeyPath(p.id)}">${p.name}</a> <span class="entry-facts">${passkeyFacts(ctx, p, relyingPartyId)}</span></div></li>`)}</ul>\n` : ''}${
    list.length >= MAX_PASSKEYS
      ? html`<p class="hint">An account can have ${MAX_PASSKEYS} passkeys, and you have that many. Remove one before you add another.</p>`
      : html`<p class="hint" data-passkey-missing>This browser cannot add a passkey. That needs JavaScript and a browser that knows passkeys.</p>
${addForm(ctx, problems, newName, list.length > 0 || newName !== '')}`
  }
</section>
`;
}

/** `asksName`: the first passkey needs no name, because there is no other to tell it apart from. */
function addForm(
  ctx: AppContext,
  problems: readonly Problem[],
  newName: string,
  asksName: boolean,
): RawHtml {
  const name = html`<div class="field">
<label for="f-passkey-name">Name of the new passkey (optional)</label>
<p class="hint" id="f-passkey-name-hint">So that you can tell your passkeys apart, for example “Phone” or “Work laptop”. Without a name, it is called “${DEFAULT_PASSKEY_NAME}”.</p>
${nameField(newName, problems, 'f-passkey-name-hint')}
</div>
`;
  return html`<form class="form" method="post" action="${PASSKEYS_PATH}" data-passkey="add" data-options="${PASSKEYS_PATH}/options" hidden>
${csrfField(ctx)}
${browserAnswer()}
${asksName ? name : ''}<div class="form-actions"><button class="button-secondary" type="submit">Add a passkey</button></div>
</form>`;
}

/** Asks once, after a sign-in with a link, if the person wants a passkey. */
export function renderPasskeyOffer(
  ctx: AppContext,
  { next, errors = [] }: PasskeyOfferView,
): string {
  const title = 'Add a passkey?';
  const fields = html`${csrfField(ctx)}
<input type="hidden" name="next" value="${next}">`;
  const forms = html`<div class="form-actions form-pair">
<form method="post" action="${PASSKEYS_PATH}" data-passkey="add" data-options="${PASSKEYS_PATH}/options" hidden>
${fields}
${browserAnswer()}
<button class="button-primary" type="submit">Add a passkey</button>
</form>
<form method="post" action="${PASSKEY_OFFER_PATH}">
${fields}
<button type="submit">No thanks</button>
</form>
</div>`;
  const body = html`<h1>${title}</h1>
<p>You are signed in. Next time, a passkey can sign you in with your fingerprint, your face or the PIN of your device, so you do not have to wait for an email. The link by email always works too.</p>
<p>If you choose “No thanks”, we do not ask again. You can still add a passkey later on your account page.</p>
${errorList(tieProblems(errors, {}), forms)}
${forms}
<p class="hint" data-passkey-missing>This browser cannot add a passkey. That needs JavaScript and a browser that knows passkeys.</p>`;
  return appLayout(ctx, { title, path: PASSKEY_OFFER_PATH, body, scripts: passkeyScripts(ctx) });
}

/** The page of one passkey, to rename or remove it. It works without a script. */
export function renderPasskey(ctx: AppContext, view: PasskeyView): string {
  const { passkey, relyingPartyId, errors = [] } = view;
  const path = passkeyPath(passkey.id);
  const problems = tieProblems(errors, PASSKEY_RULES);
  const rename = html`<form class="form" method="post" action="${path}/name">
${csrfField(ctx)}
<div class="field">
<label for="f-passkey-name">Name</label>
${nameField(view.typedName ?? passkey.name, problems)}
</div>
<div class="form-actions"><button class="button-primary" type="submit">Rename</button></div>
</form>`;
  const body = html`<p class="breadcrumb"><a href="/account">Your account</a></p>
<h1>${passkey.name}</h1>
<p class="recent-meta">${passkeyFacts(ctx, passkey, relyingPartyId)}</p>
${errorList(problems, rename)}
<section>
<h2>Rename</h2>
${rename}
</section>
<section>
<h2>Remove</h2>
<p>A removed passkey can no longer sign in to this site. Browsers that are signed in stay signed in. Your device keeps its copy until you delete it there too.</p>
<form class="form" method="post" action="${path}/remove">
${csrfField(ctx)}
<div class="form-actions"><button type="submit">Remove this passkey</button></div>
</form>
</section>`;
  return appLayout(ctx, { title: passkey.name, path, body });
}

/** Where the script puts its messages and the answer of the browser. */
function browserAnswer(): RawHtml {
  return html`<div class="notice notice--warning" role="alert" hidden></div>
<input type="hidden" name="credential">`;
}

function nameField(value: string, problems: readonly Problem[], hintId?: string): RawHtml {
  return html`<input id="f-passkey-name" name="name" maxlength="${MAX_PASSKEY_NAME_LENGTH}" autocomplete="off"${fieldState(problems, 'f-passkey-name', hintId)} value="${value}">`;
}

function passkeyPath(id: string): string {
  return `${PASSKEYS_PATH}/${encodeURIComponent(id)}`;
}

function passkeyFacts(
  ctx: RenderContext,
  passkey: Passkey,
  relyingPartyId: string | null,
): RawHtml {
  const { createdAt, lastUsedAt } = passkey;
  const elsewhere = relyingPartyId !== null && passkey.relyingPartyId !== relyingPartyId;
  const date = (iso: string) =>
    html`<time datetime="${iso}" data-relative>${formatDate(iso, ctx.config, 'short')}</time>`;
  return html`${elsewhere ? `Works only at ${passkey.relyingPartyId}, added` : 'Added'} ${date(createdAt)}, ${lastUsedAt ? html`last used ${date(lastUsedAt)}` : 'never used'}`;
}
