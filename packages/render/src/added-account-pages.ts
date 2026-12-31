import type { AddedAccount, AddedLevel } from '@local-gazetteer/core';
import { ADDED_LEVELS, limitLabel } from '@local-gazetteer/core';
import type { AppContext } from './app-layout.js';
import {
  TAKES_FOCUS,
  appLayout,
  csrfField,
  errorList,
  fieldState,
  tieProblems,
} from './app-layout.js';
import type { RenderContext } from './context.js';
import { formatDate } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { ACCOUNTS_PATH } from './moderation-menu.js';
import { ROLE_NAMES } from './role-names.js';

/** The accounts that an admin adds for people who haven't signed in yet (decision 0030). */

export const ADD_ACCOUNT_PATH = `${ACCOUNTS_PATH}/new`;
export const ADDED_ACCOUNTS_PATH = `${ACCOUNTS_PATH}/added`;
const TITLE = 'Add an account';

/** The place of an entry in the list of accounts. */
export const addedAccountPath = (id: string) => `${ACCOUNTS_PATH}#added-${id}`;

/** What someone with this role can do, and where from, if the site limits that. */
function rights(ctx: RenderContext, level: AddedLevel): string {
  const { config } = ctx;
  const { editsUntilTrusted } = config.moderation;
  const limit = config.geoGate?.edit;
  const label = limit && limitLabel(config, limit);
  if (level === 'new') {
    const review =
      editsUntilTrusted === 0
        ? 'Becomes a trusted editor with the first edit.'
        : `Edits need review. Becomes a trusted editor after ${editsUntilTrusted === 1 ? 'one published edit' : `${editsUntilTrusted} published edits`}.`;
    return label
      ? `${review} Can edit only from ${label}. Anywhere else, they can only read.`
      : review;
  }
  const where = !label
    ? ''
    : limit.trustedFromAnywhere === false
      ? ` Can edit only from ${label}. Anywhere else, they can only read.`
      : ` Can edit from anywhere, not only from ${label}.`;
  return `Edits go live without review, except on protected pages. Reviews the edits of new accounts.${where} Choose this only for someone you know.`;
}

export interface AddAccountView {
  email?: string;
  trustLevel?: string;
  errors?: readonly string[];
  /** Why nothing was added: the address has an account, or an admin added it before. */
  found?:
    | { kind: 'account'; id: string; displayName: string; isSuspended: boolean }
    | { kind: 'added'; id: string; trustLevel: AddedLevel };
}

export function renderAddAccount(ctx: AppContext, view: AddAccountView): string {
  const limit = ctx.config.geoGate?.edit;
  const problems = tieProblems(view.errors ?? [], {
    'n-email': /^Enter a full email address/,
    'n-role-choice': /^Choose a role\.$/,
    'n-role': /^Choose a role\.$/,
  });
  const form = html`<form class="form" method="post" action="${ADD_ACCOUNT_PATH}">
${csrfField(ctx)}
<div class="field">
<label for="n-email">Email address</label>
<p class="hint" id="n-email-hint">They have to sign in with this address.</p>
<input id="n-email" name="email" type="email" required maxlength="254" autocomplete="off" data-1p-ignore${fieldState(problems, 'n-email', 'n-email-hint')} value="${view.email ?? ''}">
</div>
<fieldset id="n-role" role="radiogroup"${fieldState(problems, 'n-role')}>
<legend>Role</legend>
${ADDED_LEVELS.map(
  (level, i) =>
    html`<label class="check"><input type="radio"${i === 0 ? html` id="n-role-choice"` : ''} name="trust_level" value="${level}" required aria-describedby="n-role-${level}"${view.trustLevel === level ? html` checked` : ''}> ${ROLE_NAMES[level]}</label>
<p class="hint" id="n-role-${level}">${rights(ctx, level)}</p>
`,
)}</fieldset>
<div class="form-actions"><button class="button-primary" type="submit">Add the account</button></div>
</form>`;
  const body = html`<h1>${TITLE}</h1>
<p>We’ll email this person and tell them where to sign in. They choose their own display name, and there’s no account until they do.${limit ? ` They can do this from anywhere, although other new accounts are only for people in ${limitLabel(ctx.config, limit)}.` : ''}</p>
${view.found ? foundNotice(view.found) : errorList(problems, form)}
${form}`;
  return appLayout(ctx, { title: TITLE, path: ADD_ACCOUNT_PATH, body });
}

function foundNotice(found: NonNullable<AddAccountView['found']>): RawHtml {
  const text =
    found.kind === 'added'
      ? html`An admin already added this email address, with the role ${ROLE_NAMES[found.trustLevel]}. The person hasn’t signed in yet. To choose another role, <a href="${addedAccountPath(found.id)}">remove the email address from the list</a> and add it again.`
      : html`This email address already has an account: <a href="${ACCOUNTS_PATH}/${encodeURIComponent(found.id)}">${found.displayName}</a>. ${found.isSuspended ? 'It’s suspended. You can lift the suspension there.' : 'You can change its role there.'}`;
  return html`<div class="notice notice--error"${TAKES_FOCUS}><p>Nothing was added. ${text}</p></div>`;
}

/**
 * The people who were added and haven't signed in, for the list of accounts. It is the one list
 * that shows email addresses, because nothing else tells these people apart. Each button names its
 * entry by the random id, in one form for the whole list.
 */
export function addedAccountsSection(
  ctx: AppContext,
  added: readonly AddedAccount[],
): RawHtml | '' {
  if (!added.length) return '';
  return html`<section>
<h2>Waiting for their first sign-in</h2>
<p class="hint">These people can sign in, but have no account yet. If you remove an email address, we don’t tell the person.</p>
<form method="post" action="${ACCOUNTS_PATH}">
${csrfField(ctx)}
<ul class="entry-list">${added.map((entry) => html`${addedRow(ctx, entry)}\n`)}</ul>
</form>
</section>
`;
}

function addedRow(ctx: AppContext, entry: AddedAccount): RawHtml {
  const { id, email, addedBy, emailStatus } = entry;
  const which = html`<span class="visually-hidden"> (${email})</span>`;
  const action = (step: 'email' | 'remove') => `${ADDED_ACCOUNTS_PATH}/${id}/${step}`;
  const problem = {
    sent: '',
    failed: 'The email couldn’t be sent, so they may not know that they can sign in.',
    sending: 'We don’t know if the email was sent. If you send it again, they may get it twice.',
  }[emailStatus];
  return html`<li id="added-${id}"><div class="entry-row"><span class="mail-to">${email}</span> <span class="entry-facts">${ROLE_NAMES[entry.trustLevel]}, added by <a href="${ACCOUNTS_PATH}/${encodeURIComponent(addedBy.id)}">${addedBy.displayName}</a>${addedBy.isAdmin ? '' : ' (no longer an active admin)'} on ${formatDate(entry.createdAt, ctx.config)}${emailStatus === 'sent' ? ', email sent' : ''}</span>${problem ? html` <span>${problem}</span>` : ''}<span class="entry-order">${problem ? html`<button type="submit" formaction="${action('email')}" name="attempt" value="${String(entry.attempt)}">Send the email again${which}</button>` : ''}<button type="submit" formaction="${action('remove')}">Remove this email address${which}</button></span></div></li>`;
}
