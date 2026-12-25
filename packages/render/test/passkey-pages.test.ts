import { MAX_PASSKEYS } from '@local-gazetteer/core';
import type { Passkey } from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import type { AccountView, AppContext } from '../src/index.js';
import {
  renderAccount,
  renderPasskey,
  renderPasskeyOffer,
  renderSignIn,
  renderVerify,
} from '../src/index.js';
import { ctx as readingCtx } from './fixtures.js';

const ctx: AppContext = {
  ...readingCtx,
  assets: { ...readingCtx.assets, passkeyScript: '/assets/passkeys-0123abcd.js' },
  account: { displayName: 'Dot', canReview: false },
  csrfToken: 'token-1',
};
const SCRIPT = '<script type="module" src="/assets/passkeys-0123abcd.js"></script>';

const passkey: Passkey = {
  id: 'p1',
  name: 'Phone <3',
  relyingPartyId: 'anytown.example',
  // Still March 15 in the time zone of Anytown.
  createdAt: '2026-03-16T01:00:00.000Z',
  lastUsedAt: null,
};
const account = (extra: Partial<AccountView> = {}) =>
  renderAccount(ctx, {
    displayName: 'Dot',
    pendingReviews: null,
    managesVocabulary: false,
    ...extra,
  });
const withPasskeys = (list: Passkey[], extra: Partial<AccountView> = {}) =>
  account({ passkeys: { list, relyingPartyId: 'anytown.example' }, ...extra });

describe('the sign-in page', () => {
  it('has a hidden form for a passkey, which only the script shows', () => {
    const out = renderSignIn(ctx, { next: '/edit/elm?a="b"', passkeys: true });
    expect(out).toMatch(
      /<form [^>]*action="\/login\/passkey" data-passkey="sign-in" data-options="\/login\/passkey\/options" hidden>/,
    );
    expect(out).toContain('<input type="hidden" name="credential">');
    expect(out.match(/name="next" value="\/edit\/elm\?a=&quot;b&quot;"/g)).toHaveLength(2);
    expect(out).toContain(SCRIPT);
  });

  it('says nothing about passkeys where they cannot work', () => {
    expect(renderSignIn(ctx, { next: '/' })).not.toMatch(/passkey/i);
  });
});

describe('the page of a sign-in link', () => {
  const view = { token: 't', next: '/', email: 'dot@anytown.example', newAccount: false };

  it('has a field for the script, which says that the browser knows passkeys', () => {
    const out = renderVerify(ctx, { ...view, passkeys: true });
    expect(out).toContain('<input type="hidden" name="passkeys" data-passkey-support>');
    expect(out).toContain(SCRIPT);
  });

  it('has neither the field nor the script where passkeys cannot work', () => {
    expect(renderVerify(ctx, view)).not.toMatch(/passkey/i);
  });
});

describe('the offer of a passkey', () => {
  it('has a hidden form to add one, a plain form to say no, and both go on to the same page', () => {
    const out = renderPasskeyOffer(ctx, { next: '/edit/elm?a="b"' });
    expect(out).toMatch(
      /<form [^>]*action="\/account\/passkeys" data-passkey="add" data-options="\/account\/passkeys\/options" hidden>/,
    );
    expect(out).toContain('<form method="post" action="/account/passkey-offer">');
    expect(out.match(/name="next" value="\/edit\/elm\?a=&quot;b&quot;"/g)).toHaveLength(2);
    expect(out.match(/name="csrf" value="token-1"/g)).toHaveLength(2);
    expect(out).not.toContain('name="name"');
    expect(out).toContain('later on your account page');
    expect(out).toContain(SCRIPT);
  });

  it('shows a problem', () => {
    const out = renderPasskeyOffer(ctx, { next: '/', errors: ['It <failed>.'] });
    expect(out).toContain('It &lt;failed&gt;.');
  });
});

describe('the account page', () => {
  it('says nothing about passkeys where they cannot work', () => {
    const out = account({ otherBrowsers: 1 });
    expect(out).not.toMatch(/passkey/i);
    expect(out).toContain('One other browser is signed in');
  });

  it('lists the passkeys, each with its own page', () => {
    const used = { ...passkey, id: 'p2', name: 'Key', lastUsedAt: '2026-04-02T18:00:00.000Z' };
    const old = { ...passkey, id: 'p3', relyingPartyId: 'old.example' };
    const out = withPasskeys([passkey, used, old]);
    const words = out.replace(/<\/?time[^>]*>/g, '');
    expect(out).toContain('<a class="entry-link" href="/account/passkeys/p1">Phone &lt;3</a>');
    expect(out).toContain('datetime="2026-04-02T18:00:00.000Z" data-relative>');
    expect(words).toContain('>Added Mar 15, 2026, never used<');
    expect(words).toContain('>Added Mar 15, 2026, last used Apr 2, 2026<');
    expect(words).toContain('>Works only at old.example, added Mar 15, 2026, never used<');
    expect(out).toContain(SCRIPT);
  });

  it('hides the form to add one until the script shows it, and says why', () => {
    const out = withPasskeys([]);
    expect(out).toMatch(/data-passkey="add" data-options="\/account\/passkeys\/options" hidden>/);
    expect(out).toMatch(/<p class="hint" data-passkey-missing>This browser cannot add a passkey\./);
    expect(out).toContain('name="csrf" value="token-1"');
  });

  it('asks for a name only when there is another passkey, and never insists', () => {
    expect(withPasskeys([])).not.toContain('f-passkey-name');
    expect(withPasskeys([])).not.toContain('Select a passkey');
    const out = withPasskeys([passkey]);
    expect(out).toContain('>Name of the new passkey (optional)</label>');
    expect(out).toContain('Select a passkey to rename or remove it.');
  });

  it('keeps the name that someone typed, also if the other passkey is gone', () => {
    const out = withPasskeys([], { errors: ['It failed.'], newPasskeyName: '"Mine"' });
    expect(out).toContain('It failed.');
    expect(out).toContain('value="&quot;Mine&quot;"');
  });

  it('offers no other passkey at the limit', () => {
    const list = Array.from({ length: MAX_PASSKEYS }, (_, i) => ({ ...passkey, id: `p${i}` }));
    const out = withPasskeys(list);
    expect(out).toContain('Remove one before you add another.');
    expect(out).not.toContain('data-passkey');
  });

  it('offers to sign out the other browsers only if there are any', () => {
    expect(account()).toContain('No other browser is signed in');
    expect(account()).not.toContain('sign-out-others');
    const out = account({ otherBrowsers: 2 });
    expect(out).toContain('2 other browsers are signed in');
    expect(out).toContain('action="/account/sign-out-others"');
  });
});

describe('renderPasskey', () => {
  it('renames and removes with plain forms', () => {
    const out = renderPasskey(ctx, { passkey, relyingPartyId: null });
    expect(out).toContain('<h1>Phone &lt;3</h1>');
    expect(out).toContain('action="/account/passkeys/p1/name"');
    expect(out).toContain('action="/account/passkeys/p1/remove"');
    expect(out).toContain('value="Phone &lt;3"');
    expect(out).not.toContain('Works only at');
    expect(out).not.toContain(SCRIPT);
  });

  it('shows a problem above both forms, because it can be about either', () => {
    const out = renderPasskey(ctx, { passkey, relyingPartyId: null, errors: ['It failed.'] });
    expect(out.indexOf('It failed.')).toBeGreaterThan(out.indexOf('<h1>'));
    expect(out.indexOf('It failed.')).toBeLessThan(out.indexOf('<h2>Rename</h2>'));
  });
});
