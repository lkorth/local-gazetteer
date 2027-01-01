import { NEW_TAB_WORDS } from '@local-gazetteer/core';
import type { AppContext } from './app-layout.js';
import { TAKES_FOCUS, appLayout } from './app-layout.js';
import { signInPath } from './app-pages.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { privacyPage } from './layout.js';

/**
 * What people see who are outside a limit by location (decision 0028). `label` names the places
 * inside the limit, for example "the area around Anytown". A location can be wrong, so no text
 * here says where someone is.
 */

const SEEMS = 'your connection seems to come from somewhere else';

/** What to do if the location is wrong. A comma and the next step can follow. */
export const ifWrongPlace = (label: string) =>
  `If you’re in ${label} right now, turn off your VPN or try another network`;

/** Why a change was refused, for the forms and for the API. */
export function editRefusal(label: string): string {
  return `This site takes changes only from ${label}, and ${SEEMS}.`;
}

/** Why someone who is signed out can't read, for the forms and for the API. */
export function readRefusal(label: string): string {
  return `Without an account, you can read this site only in ${label}, and ${SEEMS}.`;
}

/** What to do about a refused change, after `editRefusal`. */
export function editAdvice(label: string): string {
  return `${ifWrongPlace(label)}, and then send it again.`;
}

/** Above the forms, before someone starts to write. */
export function editNotice(label: string, canPreview: boolean): string {
  const now = canPreview
    ? 'You can write and preview here, but you can’t publish.'
    : 'You can’t send this form from here.';
  return `${editRefusal(label)} ${now} ${ifWrongPlace(label)}.`;
}

/** Above the sign-in form. Someone with an account can sign in from anywhere. */
export function newAccountNotice(label: string): string {
  return `You can sign in from anywhere if you have an account or an admin added your email address. New accounts are only for people in ${label}, and ${SEEMS}.`;
}

/** Why a new account was refused. The link in the email still works. */
export function newAccountRefusal(label: string): string {
  return `New accounts are only for people in ${label}, and ${SEEMS}. ${ifWrongPlace(label)}, and then press Create account again.`;
}

/**
 * The page for a reader outside the limit. It is the same for every address, so it doesn't tell
 * whether a page exists. `next` is where the sign-in leads.
 */
export function renderReadRefused(
  ctx: AppContext,
  { label, path, next }: { label: string; path: string; next: string },
): string {
  const title = 'You can’t read this site from here';
  const privacy = privacyPage(ctx.config);
  const body = html`<h1>${title}</h1>
<p>${ctx.config.site.name} is open to readers in ${label}, and ${SEEMS}.</p>
<p>Do you have an account? <a href="${signInPath(next)}">Sign in</a>, and you can read from anywhere.</p>
<p class="hint">${ifWrongPlace(label)}.</p>${
    privacy
      ? html`\n<p>You can still read what this site keeps about people: <a href="${privacy.path}">${privacy.label}</a>.</p>`
      : ''
  }`;
  return appLayout(ctx, { title, path, body });
}

export interface RefusedFormView {
  path: string;
  /** Why, and what to do about it. */
  reason: string;
  /** Where to sign in, for someone who is signed out. */
  signInNext?: string;
  /** The fields of the form that the browser sent. */
  sent: readonly (readonly [name: string, value: string])[];
}

/** The answer to a form that has no better place for the problem. It keeps what the person sent. */
export function renderRefusedForm(ctx: AppContext, view: RefusedFormView): string {
  const title = 'Nothing has changed';
  const signIn: RawHtml | '' =
    view.signInNext === undefined
      ? ''
      : html`<p><a href="${signInPath(view.signInNext)}" target="_blank">Sign in ${NEW_TAB_WORDS}</a></p>\n`;
  const body = html`<h1>${title}</h1>
<div class="notice notice--error"${TAKES_FOCUS}><p>${view.reason}</p></div>
${signIn}${
    view.sent.length
      ? html`<p>This page keeps what you sent, so leave it open.</p>
<form class="form" method="post" action="${view.path}">
${view.sent.map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}">\n`)}<div class="form-actions"><button class="button-primary" type="submit">Send the form again</button></div>
</form>`
      : ''
  }`;
  return appLayout(ctx, { title, path: view.path, body });
}
