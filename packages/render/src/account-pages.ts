import type {
  AccountChange,
  AccountDetails,
  AccountSummary,
  TrustLevel,
} from '@local-gazetteer/core';
import { MAX_REASON_LENGTH, TRUST_LEVELS, assignableLevels } from '@local-gazetteer/core';
import type { AppContext, Problem } from './app-layout.js';
import { appLayout, csrfField, errorList, fieldState, tieProblems } from './app-layout.js';
import type { RenderContext } from './context.js';
import { formatDate, formatDateTime } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { ACCOUNTS_PATH, ACCOUNTS_TITLE } from './moderation-menu.js';

/** The admin pages for accounts: roles, suspensions and who changed them (decision 0018). */

const ROLE_NAMES: Readonly<Record<TrustLevel, string>> = {
  new: 'New',
  trusted: 'Trusted',
  moderator: 'Moderator',
  admin: 'Admin',
};

/** What each role adds, so an admin sees what they hand out. */
function roleRights(ctx: RenderContext, level: TrustLevel): string {
  const { editsUntilTrusted } = ctx.config.moderation;
  switch (level) {
    case 'new':
      return editsUntilTrusted === 0
        ? 'Becomes trusted with the next edit.'
        : `Edits wait for review. Becomes trusted after ${editsUntilTrusted === 1 ? 'one more published edit' : `${editsUntilTrusted} more published edits`}.`;
    case 'trusted':
      return 'Edits go live at once. Reviews the edits of new accounts.';
    case 'moderator':
      return 'Also approves, renames and rejects tags.';
    case 'admin':
      return `Also changes ${ctx.config.labels.areas.toLowerCase()}, place types and events, gives and removes roles, and suspends accounts.`;
  }
}

export interface AccountsView {
  /** Every admin and moderator. Only on the first page. */
  staff: readonly AccountSummary[];
  /** One page of the other accounts, newest first. */
  others: readonly AccountSummary[];
  /** The latest changes of all accounts. Only on the first page. */
  changes: readonly AccountChange[];
  /** True if older changes exist than the ones in `changes`. */
  hasOlderChanges: boolean;
  page: number;
  hasNext: boolean;
}

export function renderAccounts(ctx: AppContext, view: AccountsView): string {
  const isFirst = view.page === 1;
  const previous = view.page === 2 ? ACCOUNTS_PATH : `${ACCOUNTS_PATH}?page=${view.page - 1}`;
  const body = html`<h1>${ACCOUNTS_TITLE}</h1>
${searchForm('')}
${
  isFirst
    ? html`<section>
<h2>Admins and moderators</h2>
${accountList(ctx, view.staff, 'No admins or moderators.')}
</section>
`
    : ''
}<section>
<h2>Other accounts${isFirst ? '' : `, page ${view.page}`}</h2>
${accountList(ctx, view.others, isFirst ? 'No other accounts yet.' : 'No more accounts.')}
${isFirst && !view.hasNext ? '' : html`<p class="editor-links">${isFirst ? '' : html`<a href="${previous}">Newer accounts</a> `}${view.hasNext ? html`<a href="${ACCOUNTS_PATH}?page=${view.page + 1}">Older accounts</a>` : ''}</p>\n`}</section>
${
  isFirst
    ? html`<section>
<h2>Recent account changes</h2>
${changeList(ctx, view.changes)}
${view.hasOlderChanges ? html`<p class="hint">Older changes are not shown here. Look for them on the page of the account.</p>\n` : ''}</section>`
    : ''
}`;
  return appLayout(ctx, { title: ACCOUNTS_TITLE, path: ACCOUNTS_PATH, body });
}

export interface AccountSearchView {
  query: string;
  found: readonly AccountSummary[];
  /** True if more accounts match than the page shows. */
  hasMore: boolean;
}

export function renderAccountSearch(ctx: AppContext, view: AccountSearchView): string {
  const body = html`<h1>Find an account</h1>
${searchForm(view.query)}
<section>
<h2>Results</h2>
${accountList(ctx, view.found, 'No account has this name or email address.')}
${view.hasMore ? html`<p class="hint">More accounts match. Type more of the name.</p>\n` : ''}</section>`;
  // The answer to a POST at the address of the list, which the menu leads back to.
  const title = 'Find an account';
  return appLayout(ctx, { title, path: ACCOUNTS_PATH, body, belowMenuPage: true });
}

/** What an admin sent, shown again after a problem. */
export interface SentAccountForm {
  input: { trustLevel: string } | { status: string };
  reason: string;
  /** The version of the account that the form carries. */
  version: string;
  errors: readonly string[];
}

export interface AccountAdminView {
  account: AccountDetails;
  changes: readonly AccountChange[];
  /** True if older changes exist than the ones in `changes`. */
  hasOlderChanges: boolean;
  /** The latest new display names. */
  names: readonly AccountChange[];
  hasOlderNames: boolean;
  /** True if the admin looks at their own account. */
  isSelf: boolean;
  sent?: SentAccountForm;
}

/** One account, with a form for the role, a form for the suspension, the past changes and the earlier names. */
export function renderAccountAdmin(ctx: AppContext, view: AccountAdminView): string {
  const { account, sent } = view;
  const version = String(account.version);
  const suspended = account.status === 'suspended';
  const sentRole = sent && 'trustLevel' in sent.input ? { ...sent, ...sent.input } : null;
  const sentStatus = sent && 'status' in sent.input ? sent : null;
  const roleProblems = accountProblems('role', sentRole?.errors);
  const statusProblems = accountProblems('status', sentStatus?.errors);
  const role = roleForm(ctx, {
    id: account.id,
    version: sentRole?.version ?? version,
    selected: sentRole?.trustLevel ?? account.trustLevel,
    reason: sentRole?.reason ?? '',
    allowed: assignableLevels(account),
    problems: roleProblems,
  });
  const status = statusForm(ctx, {
    id: account.id,
    version: sentStatus?.version ?? version,
    status: suspended ? 'active' : 'suspended',
    reason: sentStatus?.reason ?? '',
    problems: statusProblems,
  });
  const body = html`<h1>${account.displayName}</h1>
<p>${account.email ? html`<span class="mail-to">${account.email}</span>` : 'No email address, so nobody can sign in to this account.'}</p>
<p class="recent-meta">${facts(ctx, account)}</p>
${suspended ? html`<div class="notice notice--warning"><p>This account is suspended. It cannot sign in, edit or review.</p></div>\n` : ''}${account.onlyAdmin ? html`<div class="notice"><p>This is the only active admin, and the site always needs one. Make someone else an admin before you change this account.</p></div>\n` : view.isSelf ? html`<div class="notice"><p>This is your own account. If you give up the admin role, only another admin can give it back. If you suspend yourself, you are signed out, and only another admin can lift the suspension.</p></div>\n` : ''}<section>
<h2>Role</h2>
${errorList(roleProblems, role)}
${role}
</section>
<section>
<h2>${suspended ? 'Lift the suspension' : 'Suspend'}</h2>
<p>${suspended ? `The person can sign in again, with the role ${ROLE_NAMES[account.trustLevel]}.` : 'A suspension signs the person out everywhere. They cannot sign in, edit or review until an admin lifts it. Their published edits stay.'}</p>
${errorList(statusProblems, status)}
${status}
</section>
<section>
<h2>Changes</h2>
${changeList(ctx, view.changes)}
${view.hasOlderChanges ? html`<p class="hint">Older changes are not shown. The audit log in the database has them.</p>\n` : ''}</section>${
    view.names.length
      ? html`
<section>
<h2>Earlier names</h2>
${changeList(ctx, view.names)}
${view.hasOlderNames ? html`<p class="hint">Older names are not shown. The audit log in the database has them.</p>\n` : ''}</section>`
      : ''
  }`;
  return appLayout(ctx, { title: account.displayName, path: accountPath(account.id), body });
}

/** For an admin who is signed out: the form they sent, with nothing about the account. */
export function renderUnsavedAccountForm(
  ctx: AppContext,
  view: SentAccountForm & { id: string },
): string {
  const title = 'Your change is not saved';
  const { id, version, reason, input } = view;
  const problems = accountProblems('trustLevel' in input ? 'role' : 'status', view.errors);
  const form =
    'trustLevel' in input
      ? roleForm(ctx, {
          id,
          version,
          reason,
          problems,
          selected: input.trustLevel,
          allowed: TRUST_LEVELS,
        })
      : statusForm(ctx, {
          id,
          version,
          reason,
          problems,
          status: input.status === 'active' ? 'active' : 'suspended',
        });
  const body = html`<h1>${title}</h1>
${errorList(problems, form)}
${form}`;
  return appLayout(ctx, { title, path: ACCOUNTS_PATH, body });
}

function accountPath(id: string): string {
  return `${ACCOUNTS_PATH}/${encodeURIComponent(id)}`;
}

/** A POST form, so that no name or email address gets into a URL. */
function searchForm(query: string): RawHtml {
  return html`<form class="form" method="post" action="${ACCOUNTS_PATH}" role="search">
<div class="field">
<label for="a-query">Find an account</label>
<p class="hint" id="a-query-hint">A part of the display name, or the whole email address.</p>
<input id="a-query" name="q" type="search" required maxlength="254" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="a-query-hint" value="${query}">
</div>
<div class="form-actions"><button type="submit">Find</button></div>
</form>`;
}

function accountList(
  ctx: RenderContext,
  accounts: readonly AccountSummary[],
  empty: string,
): RawHtml {
  return accounts.length
    ? html`<ul class="entry-list">${accounts.map((a) => html`<li><div class="entry-row"><a href="${accountPath(a.id)}">${a.displayName}</a> <span class="entry-facts">${facts(ctx, a)}</span></div></li>`)}</ul>`
    : html`<p class="empty">${empty}</p>`;
}

/** The facts that tell two accounts with the same name apart. */
function facts(ctx: RenderContext, account: AccountSummary): string {
  const edits =
    account.publishedEdits === 1
      ? '1 published edit'
      : `${account.publishedEdits.toLocaleString('en-US')} published edits`;
  return [
    ...(account.status === 'suspended' ? ['Suspended'] : []),
    ROLE_NAMES[account.trustLevel],
    edits,
    `joined ${formatDate(account.createdAt, ctx.config)}`,
  ].join(', ');
}

/** The problems of the form for the role or of the one for the suspension. */
function accountProblems(form: 'role' | 'status', errors: readonly string[] = []): Problem[] {
  const role =
    /^choose a role$|^this account has that role |^a suspended account cannot get more rights/;
  return tieProblems(errors, {
    // The link leads to a button that can take the focus. The group around it names the problem.
    ...(form === 'role' ? { 'a-role-choice': role, 'a-role': role } : {}),
    [`a-${form}-reason`]: /^give a reason, |^a reason has at most /,
  });
}

function roleForm(
  ctx: AppContext,
  form: {
    id: string;
    version: string;
    selected: string;
    reason: string;
    allowed: readonly TrustLevel[];
    problems: readonly Problem[];
  },
): RawHtml {
  const first = form.allowed.find((level) => level === form.selected) ?? form.allowed[0];
  const choices = TRUST_LEVELS.map(
    (level) =>
      html`<label class="check"><input type="radio"${level === first ? html` id="a-role-choice"` : ''} name="trust_level" value="${level}" required aria-describedby="a-role-${level}"${!form.allowed.includes(level) ? html` disabled` : level === form.selected ? html` checked` : ''}> ${ROLE_NAMES[level]}</label>
<p class="hint" id="a-role-${level}">${roleRights(ctx, level)}</p>`,
  );
  return html`<form class="form" method="post" action="${accountPath(form.id)}/role">
${csrfField(ctx)}
<input type="hidden" name="version" value="${form.version}">
<fieldset id="a-role" role="radiogroup"${fieldState(form.problems, 'a-role')}>
<legend>New role</legend>
${choices}
${form.allowed.length < TRUST_LEVELS.length ? html`<p class="hint">A suspended account cannot get more rights. Lift the suspension first.</p>\n` : ''}</fieldset>
${reasonField('a-role-reason', form.reason, form.problems)}
<div class="form-actions"><button class="button-primary" type="submit">Change the role</button></div>
</form>`;
}

function statusForm(
  ctx: AppContext,
  form: {
    id: string;
    version: string;
    status: 'active' | 'suspended';
    reason: string;
    problems: readonly Problem[];
  },
): RawHtml {
  return html`<form class="form" method="post" action="${accountPath(form.id)}/status">
${csrfField(ctx)}
<input type="hidden" name="version" value="${form.version}">
<input type="hidden" name="status" value="${form.status}">
${reasonField('a-status-reason', form.reason, form.problems)}
<div class="form-actions"><button type="submit">${form.status === 'suspended' ? 'Suspend the account' : 'Lift the suspension'}</button></div>
</form>`;
}

function reasonField(id: string, value: string, problems: readonly Problem[]): RawHtml {
  return html`<div class="field">
<label for="${id}">Reason</label>
<p class="hint" id="${id}-hint">Other admins see it, and it stays in the log. Leave out private details.</p>
<textarea id="${id}" name="reason" rows="2" required maxlength="${MAX_REASON_LENGTH}"${fieldState(problems, id, `${id}-hint`)}>
${value}</textarea>
</div>`;
}

function changeList(ctx: RenderContext, changes: readonly AccountChange[]): RawHtml {
  return changes.length
    ? html`<ol class="recent-list">${changes.map((c) => html`<li><p>${changeSentence(c)}</p>${c.reason ? html`<p>${c.reason}</p>` : ''} <time class="recent-meta" datetime="${c.at}" data-relative>${formatDateTime(c.at, ctx.config)}</time></li>`)}</ol>`
    : html`<p class="empty">No changes yet.</p>`;
}

function changeSentence(change: AccountChange): RawHtml {
  const { edit, previousLevel } = change;
  const link = (id: string, name: string) => html`<a href="${accountPath(id)}">${name}</a>`;
  const account = link(change.accountId, change.accountName);
  // Two admins can have the same name, and the link tells them apart.
  const actor = change.actorId ? link(change.actorId, change.actorName) : change.actorName;
  if (!edit) return html`${account} became the first admin.`;
  if ('displayName' in edit)
    return html`${account} changed their name from “${edit.displayName[0]}” to “${edit.displayName[1]}”.`;
  if ('trustLevel' in edit)
    return html`${actor} changed ${account} from ${previousLevel ? ROLE_NAMES[previousLevel] : 'an unknown role'} to ${ROLE_NAMES[edit.trustLevel]}.`;
  return edit.status === 'suspended'
    ? html`${actor} suspended ${account}.`
    : html`${actor} lifted the suspension of ${account}.`;
}
