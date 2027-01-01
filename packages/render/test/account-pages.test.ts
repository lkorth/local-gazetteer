import type {
  AccountChange,
  AccountDetails,
  AccountSummary,
  AddedAccount,
  GeoGateConfig,
} from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import type { AppContext } from '../src/index.js';
import {
  renderAccountAdmin,
  renderAccountSearch,
  renderAccounts,
  renderAddAccount,
  renderRemoveAccount,
  renderUnsavedAccountForm,
} from '../src/index.js';
import { moderation, ctx as readingCtx } from './fixtures.js';

const ctx: AppContext = {
  ...readingCtx,
  account: { displayName: 'Root', canReview: true },
  csrfToken: 'tok"en',
};
const withThreshold = (editsUntilTrusted: number): AppContext => ({
  ...ctx,
  config: { ...ctx.config, moderation: { editsUntilTrusted } },
});

const sam: AccountSummary = {
  id: 'id-1',
  displayName: 'Sam <3',
  trustLevel: 'moderator',
  status: 'active',
  createdAt: '2026-03-16T01:00:00.000Z',
  publishedEdits: 1,
};
const details: AccountDetails = {
  ...sam,
  email: 'sam@anytown.example',
  version: 4,
  onlyAdmin: false,
  removedAt: null,
};
const change: AccountChange = {
  actorId: 'id-9',
  actorName: 'Ro & Co',
  accountId: 'id-1',
  accountName: 'Sam <3',
  at: '2026-03-16T01:00:00.000Z',
  edit: { trustLevel: 'moderator' },
  previousLevel: 'trusted',
  reason: 'Knows <tags>',
};
const overview = {
  added: [],
  staff: [sam],
  others: [],
  changes: [change],
  hasOlderChanges: false,
  page: 1,
  hasNext: false,
};

describe('the people who were added', () => {
  const rosa: AddedAccount = {
    id: 'a1',
    email: 'rosa&co@anytown.example',
    trustLevel: 'trusted',
    addedBy: { id: 'id-9', displayName: 'Ro <3', isAdmin: true },
    createdAt: '2026-03-16T01:00:00.000Z',
    emailStatus: 'sent',
    attempt: 1,
  };
  const list = (extra: Partial<AddedAccount> = {}) =>
    renderAccounts(ctx, { ...overview, added: [{ ...rosa, ...extra }] });

  it('are on the list with who added them, and each button says which one it is for', () => {
    const out = list();
    expect(out).toContain('Waiting for their first sign-in');
    expect(out).toContain(
      'Trusted editor, added by <a href="/admin/accounts/id-9">Ro &lt;3</a> on March 15, 2026, email sent',
    );
    expect(out).toContain('formaction="/admin/accounts/added/a1/remove"');
    expect(out).toContain('<span class="visually-hidden"> (rosa&amp;co@anytown.example)</span>');
    expect(out).toContain('name="csrf" value="tok&quot;en"');
    expect(out).not.toContain('Send the email again');
  });

  it('say if the email failed, or if nobody knows, and offer another try', () => {
    const failed = list({ emailStatus: 'failed', attempt: 2 });
    expect(failed).toContain('The email couldn’t be sent');
    expect(failed).toContain(
      'formaction="/admin/accounts/added/a1/email" name="attempt" value="2"',
    );
    const unknown = list({ emailStatus: 'sending' });
    expect(unknown).toContain('they may get it twice');
    expect(unknown).toContain('Send the email again');
    expect(failed + unknown).not.toContain(', email sent');
  });

  it('say if the admin who added them lost the role', () => {
    const out = list({ addedBy: { ...rosa.addedBy, isAdmin: false } });
    expect(out).toContain('</a> (no longer an active admin) on');
  });

  it('have no section if there are none', () => {
    const out = renderAccounts(ctx, overview);
    expect(out).not.toContain('Waiting for their first sign-in');
    expect(out).toContain('<a href="/admin/accounts/new">Add an account</a>');
  });

  it('never put an email address into a web address', () => {
    for (const out of [list(), list({ emailStatus: 'failed' })])
      expect(out).not.toMatch(/(?:href|action|formaction|id)="[^"]*rosa/);
  });
});

describe('the form that adds an account', () => {
  const withGate = (geoGate: GeoGateConfig, editsUntilTrusted = 3): AppContext => ({
    ...ctx,
    config: { ...ctx.config, geoGate, moderation: { editsUntilTrusted } },
  });
  const edit = { regions: ['US-XX'], label: 'Anytown and nearby' };

  it('says what each role can do, and chooses none', () => {
    const out = renderAddAccount(withThreshold(3), {});
    expect(out).toContain('Edits need review. Becomes a trusted editor after 3 published edits.');
    expect(out).toContain('Edits go live without review, except on protected pages.');
    expect(out).toContain('Choose this only for someone you know.');
    expect(out).not.toContain(' checked');
    expect(out).not.toMatch(/value="(?:moderator|admin)"/);
    expect(renderAddAccount(withThreshold(1), {})).toContain('after one published edit.');
    expect(renderAddAccount(withThreshold(0), {})).toContain('with the first edit.');
  });

  it('says nothing about places on a site that limits only reading, or nothing', () => {
    for (const geoGate of [{}, { read: { countries: ['US'], label: 'Anytown and nearby' } }]) {
      const out = renderAddAccount(withGate(geoGate), {});
      expect(out).not.toContain('Anytown and nearby');
      expect(out).not.toContain('anywhere');
    }
  });

  it('says from where each role can edit on a site with a limit', () => {
    const out = renderAddAccount(withGate({ edit }), {});
    expect(out).toContain(
      'Can edit only from Anytown and nearby. Anywhere else, they can only read.',
    );
    expect(out).toContain('Can edit from anywhere, not only from Anytown and nearby.');
    expect(out).toContain('although other new accounts are only for people in Anytown and nearby');
    const strict = renderAddAccount(
      withGate({ edit: { ...edit, trustedFromAnywhere: false } }),
      {},
    );
    expect(strict).not.toContain('Can edit from anywhere');
    expect(strict.split('Can edit only from Anytown and nearby.')).toHaveLength(3);
  });

  it('leads to the account or to the entry that is there already', () => {
    const account = { kind: 'account', id: 'id-1', displayName: 'Sam <3' } as const;
    const active = renderAddAccount(ctx, { found: { ...account, isSuspended: false } });
    expect(active).toContain(
      'already has an account: <a href="/admin/accounts/id-1">Sam &lt;3</a>',
    );
    expect(active).not.toContain('suspended');
    expect(renderAddAccount(ctx, { found: { ...account, isSuspended: true } })).toContain(
      'It’s suspended.',
    );
    const found = { kind: 'added', id: 'a1', trustLevel: 'new' } as const;
    expect(renderAddAccount(ctx, { found })).toContain('href="/admin/accounts#added-a1"');
  });

  it('keeps what the admin sent', () => {
    const out = renderAddAccount(ctx, { email: '"x', trustLevel: 'trusted', errors: ['No.'] });
    expect(out).toContain('value="&quot;x"');
    expect(out).toMatch(/value="trusted"[^>]* checked/);
  });
});

describe('the list of accounts', () => {
  it('shows the facts of each account, escaped and with the date of the locality', () => {
    const out = renderAccounts(ctx, overview);
    expect(out).toContain('<a href="/admin/accounts/id-1">Sam &lt;3</a>');
    expect(out).toContain('Moderator, 1 published edit, joined March 15, 2026');
    expect(out).toContain('No other accounts yet.');
    expect(out).not.toContain('Older accounts');
  });

  it('marks suspended accounts', () => {
    const others: AccountSummary[] = [
      { ...sam, trustLevel: 'new', status: 'suspended', publishedEdits: 1200 },
    ];
    expect(renderAccounts(ctx, { ...overview, others })).toContain(
      'Suspended, New, 1,200 published edits',
    );
  });

  it('links to newer and older accounts, and shows the rest on the first page only', () => {
    expect(renderAccounts(ctx, { ...overview, hasNext: true })).toContain(
      '<a href="/admin/accounts?page=2">Older accounts</a>',
    );
    const second = renderAccounts(ctx, { ...overview, page: 2 });
    expect(second).toContain('<a href="/admin/accounts">Newer accounts</a>');
    expect(second).not.toContain('Recent account changes');
    expect(second).not.toContain('Admins and moderators');
    expect(second).toContain('No more accounts.');
    expect(renderAccounts(ctx, { ...overview, page: 3 })).toContain('?page=2">Newer accounts');
  });

  it('says who changed what, and why', () => {
    const changes: AccountChange[] = [
      change,
      { ...change, edit: { status: 'suspended' }, previousLevel: null },
      { ...change, edit: { status: 'active' }, previousLevel: null },
      { ...change, edit: null, previousLevel: null, reason: '' },
      { ...change, edit: { addedAs: 'trusted' }, previousLevel: null, reason: '' },
      { ...change, actorId: null, previousLevel: null },
    ];
    const out = renderAccounts(ctx, { ...overview, changes });
    const link = '<a href="/admin/accounts/id-1">Sam &lt;3</a>';
    const by = '<a href="/admin/accounts/id-9">Ro &amp; Co</a>';
    expect(out).toContain(`${by} changed ${link}’s role from Trusted editor to Moderator.`);
    expect(out).toContain('<p>Knows &lt;tags&gt;</p>');
    expect(out).toContain(
      '<time class="recent-meta" datetime="2026-03-16T01:00:00.000Z" data-relative>Mar 15, 2026, 8:00 PM</time>',
    );
    expect(out).toContain(`${by} suspended ${link}.`);
    expect(out).toContain(`${by} lifted ${link}’s suspension.`);
    expect(out).toContain(`${link} became the first admin.`);
    expect(out).toContain(`${by} added ${link} with the role Trusted editor.`);
    expect(out).toContain(
      `<p>Ro &amp; Co changed ${link}’s role from an unknown role to Moderator.`,
    );
    expect(renderAccounts(ctx, { ...overview, changes: [] })).toContain('No changes yet.');
  });
});

describe('the search for an account', () => {
  it('posts the query, so that it never gets into a URL', () => {
    const out = renderAccountSearch(ctx, { query: '"><b>', found: [], hasMore: false });
    expect(out).toContain('method="post" action="/admin/accounts" role="search"');
    expect(out).toContain('value="&quot;&gt;&lt;b&gt;"');
    expect(out).toContain('No account has this name or email address.');
  });

  it('is not the page that the menu leads to', () => {
    const view = { query: 'sam', found: [sam], hasMore: false };
    const link = (value: string) => `href="/admin/accounts" aria-current="${value}"`;
    expect(renderAccountSearch({ ...ctx, moderation }, view)).toContain(link('true'));
    expect(renderAccounts({ ...ctx, moderation }, overview)).toContain(link('page'));
  });

  it('says that more accounts match', () => {
    const view = { query: 'sam', found: [sam], hasMore: true };
    expect(renderAccountSearch(ctx, view)).toContain('More accounts match.');
  });
});

describe('the page of an account', () => {
  const view = {
    account: details,
    changes: [],
    hasOlderChanges: false,
    names: [],
    hasOlderNames: false,
    isSelf: false,
  };

  it('has a form for the role and one for the suspension', () => {
    const out = renderAccountAdmin(ctx, view);
    expect(out).toContain('sam@anytown.example');
    expect(out).toContain('action="/admin/accounts/id-1/role"');
    expect(out).toMatch(/value="moderator"[^>]* checked>/);
    expect(out).toContain('action="/admin/accounts/id-1/status"');
    expect(out).toContain('name="status" value="suspended"');
    expect(out.match(/name="version" value="4"/g)).toHaveLength(2);
    expect(out.match(/name="csrf" value="tok&quot;en"/g)).toHaveLength(2);
    expect(out).not.toContain(' disabled');
    expect(out).not.toContain('This is');
  });

  it('offers a suspended account no higher role, and offers to lift the suspension', () => {
    const account = { ...details, status: 'suspended', email: null } as const;
    const out = renderAccountAdmin(ctx, { ...view, account });
    expect(out).toContain('No email address');
    expect(out).toMatch(/value="admin"[^>]* disabled>/);
    expect(out).not.toMatch(/value="trusted"[^>]* disabled>/);
    expect(out).toContain('name="status" value="active"');
    expect(out).toContain('with the role Moderator');
  });

  it('never checks a role that cannot be chosen, because the browser then sends no role', () => {
    const account = { ...details, trustLevel: 'trusted', status: 'suspended' } as const;
    const sent = { input: { trustLevel: 'admin' }, reason: 'x', version: '4', errors: ['wrong'] };
    const out = renderAccountAdmin(ctx, { ...view, account, sent });
    expect(out).toMatch(/value="admin"[^>]* disabled>/);
    expect(out).not.toContain(' checked');
  });

  it('says when older changes are not shown', () => {
    const older = { hasOlderChanges: true };
    expect(renderAccountAdmin(ctx, view)).not.toContain('Older changes');
    expect(renderAccountAdmin(ctx, { ...view, ...older })).toContain('Older changes aren’t shown.');
    expect(renderAccounts(ctx, { ...overview, ...older })).toContain('Older changes aren’t shown');
  });

  it('warns about the only admin and about the own account', () => {
    const account = { ...details, onlyAdmin: true };
    expect(renderAccountAdmin(ctx, { ...view, account, isSelf: true })).toContain(
      'This is the only active admin',
    );
    const own = renderAccountAdmin(ctx, { ...view, isSelf: true });
    expect(own).toContain('This is your own account');
    expect(own).toContain('If you suspend yourself, you are signed out');
  });

  it('shows a form with a problem again, filled in, and leaves the other form alone', () => {
    const sent = { reason: '</textarea><b>', version: '3', errors: ['wrong'] };
    const role = renderAccountAdmin(ctx, {
      ...view,
      sent: { ...sent, input: { trustLevel: 'admin' } },
    });
    expect(role).toMatch(/value="admin"[^>]* checked>/);
    expect(role.match(/&lt;\/textarea&gt;&lt;b&gt;/g)).toHaveLength(1);
    expect(role).toContain('name="version" value="3"');
    expect(role).toContain('name="version" value="4"');
    const status = renderAccountAdmin(ctx, {
      ...view,
      sent: { ...sent, input: { status: 'suspended' } },
    });
    expect(status).toMatch(/value="moderator"[^>]* checked>/);
    expect(status.indexOf('<li id="problem-1">wrong</li>')).toBeGreaterThan(
      status.indexOf('Change the role'),
    );
  });

  it('says when a new account becomes trusted', () => {
    const out = (n: number) => renderAccountAdmin(withThreshold(n), view);
    expect(out(0)).toContain('Becomes a trusted editor with the next edit.');
    expect(out(1)).toContain('after one more published edit.');
    expect(out(3)).toContain('after 3 more published edits.');
  });
});

describe('a form from someone who is signed out', () => {
  it('comes back filled in, for each of the two forms', () => {
    const view = { id: 'a/b', version: '3', reason: 'Because', errors: ['signed out'] };
    const signedOut: AppContext = { ...ctx, account: null, csrfToken: null };
    const role = renderUnsavedAccountForm(signedOut, { ...view, input: { trustLevel: 'admin' } });
    expect(role).toContain('action="/admin/accounts/a%2Fb/role"');
    expect(role).toMatch(/value="admin"[^>]* checked>/);
    expect(role).toContain('Because');
    for (const status of ['active', 'suspended'])
      expect(renderUnsavedAccountForm(signedOut, { ...view, input: { status } })).toContain(
        `name="status" value="${status}"`,
      );
  });
});

describe('the earlier names of an account', () => {
  it('are a list of their own, escaped, and only if there are any', () => {
    const renamed: AccountChange = {
      ...change,
      actorId: 'id-1',
      actorName: 'Sam <3',
      edit: { displayName: ['Dot & Co', 'Sam <3'] },
      previousLevel: null,
      reason: '',
    };
    const view = { account: details, changes: [], hasOlderChanges: false, isSelf: false };
    const none = renderAccountAdmin(ctx, { ...view, names: [], hasOlderNames: false });
    expect(none).not.toContain('Previous display names');
    const out = renderAccountAdmin(ctx, { ...view, names: [renamed], hasOlderNames: true });
    expect(out).toContain('No changes yet.');
    expect(out).toContain('Older display names aren’t shown.');
    expect(out).not.toContain('Older changes');
    expect(out.slice(out.indexOf('<h2>Previous display names</h2>'))).toContain(
      '<p><a href="/admin/accounts/id-1">Sam &lt;3</a> changed their display name from “Dot &amp; Co” to “Sam &lt;3”.</p>',
    );
  });
});

describe('the removal of an account', () => {
  const question = (extra: Partial<AccountDetails> = {}, isSelf = false) =>
    renderRemoveAccount(ctx, { account: { ...details, ...extra }, isSelf });

  it('names the account, escaped, and asks once more', () => {
    const out = question();
    expect(out).toContain('<strong>Sam &lt;3</strong>, <span class="mail-to">sam@anytown.example<');
    expect(out).toContain('method="post" action="/admin/accounts/id-1/remove"');
    expect(out).toContain('name="version" value="4"');
    expect(out).toContain('<a href="/admin/accounts/id-1">Keep this account</a>');
    expect(out).not.toContain('class="notice');
  });

  it('warns about a suspended account and about the own one', () => {
    expect(question({ status: 'suspended' })).toContain('the new account won’t be suspended');
    expect(question({}, true)).toContain('you’re no longer an admin.');
  });

  it('speaks of no email address if the account has none', () => {
    const out = question({ status: 'suspended', email: null });
    expect(out).toContain('<p>The display name and earlier ones');
    expect(out.slice(out.indexOf('<main'))).not.toMatch(/email|sign up again|class="notice/);
  });

  it('has no button for the only admin', () => {
    const out = question({ onlyAdmin: true }, true);
    expect(out).toContain('This is the only active admin');
    expect(out).not.toContain('action="/admin/accounts/id-1/remove"');
  });

  it('leaves a page with the past changes and no form', () => {
    const removed = {
      ...change,
      edit: { removed: true },
      previousLevel: null,
      reason: '',
    } as const;
    const out = renderAccountAdmin(ctx, {
      account: { ...details, status: 'suspended', removedAt: '2026-03-20T01:00:00.000Z' },
      changes: [removed],
      hasOlderChanges: true,
      names: [],
      hasOlderNames: false,
      isSelf: false,
    });
    expect(out).toContain('This account was removed on March 19, 2026.');
    expect(out).toContain('1 published edit, joined March 15, 2026');
    expect(out).toContain(
      '<a href="/admin/accounts/id-9">Ro &amp; Co</a> removed <a href="/admin/accounts/id-1">Sam &lt;3</a>’s account.',
    );
    expect(out).toContain('Older changes aren’t shown.');
    expect(out).not.toMatch(/Suspended|Moderator|action="\/admin\/accounts\/id-1/);
  });
});
