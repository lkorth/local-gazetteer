import { describe, expect, it } from 'vitest';
import type { AccountView, AppContext, OwnEditsView } from '../src/index.js';
import { renderAccount, renderNameForm, renderOwnEdits } from '../src/index.js';
import { ctx as readingCtx, moderation, ownAccount, ownEdit } from './fixtures.js';

const ctx: AppContext = {
  ...readingCtx,
  account: { displayName: 'Dot', canReview: false },
  csrfToken: 'tok"en',
};
const account = (extra: Partial<AccountView> = {}) =>
  renderAccount(ctx, { ...ownAccount, ...extra });

describe('the account page', () => {
  it('starts with moderation and the edits, and groups the rest in one section', () => {
    const headings = (extra: Partial<AccountView>) =>
      [...account(extra).matchAll(/<h([1-6])[^>]*>(?:<a [^>]*>)?([^<]*)</g)].map(
        (m) => `${m[1]} ${m[2]}`,
      );
    const passkeys = { list: [], relyingPartyId: 'anytown.example' };
    const start = ['1 Your account', '2 Your edits', '2 Account and sign-in'];
    const browsers = ['3 Other browsers', '3 This browser'];
    expect(headings({ passkeys })).toEqual([...start, '3 Passkeys', ...browsers]);
    // Where passkeys cannot work.
    expect(headings({})).toEqual([...start, ...browsers]);
    // The first heading that shows says what the first part is about.
    expect(account()).toContain('<h1 class="visually-hidden">Your account</h1>');
    expect(headings({ moderation }).slice(0, 3)).toEqual([start[0], '2 Moderation', start[1]]);

    const out = account({ passkeys, moderation, errors: ['It failed.'] });
    const order = ['It failed.', 'href="/admin"', 'id="edits"', '<dl ', 'id="passkeys"'];
    const places = order.map((text) => out.indexOf(text));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  it('shows the name with a link to change it, and the email address', () => {
    const out = account({ displayName: 'Dot <3' });
    expect(out).toContain('Dot &lt;3 <a href="/account/name">Change your display name</a>');
    expect(out).toContain('dot@anytown.example');
    expect(account({ email: null })).not.toContain('Email address');
  });

  it('tells a new account how its edits get published', () => {
    expect(account()).toContain(
      'After 3 more approved edits, your edits go live right away, except',
    );
    expect(account({ editsStillNeeded: 1 })).toContain('After one more approved edit, your edits');
    expect(account({ editsStillNeeded: 0 })).toContain(
      'Your next edit goes live right away, except',
    );
    for (const role of ['trusted', 'moderator', 'admin'] as const) {
      const out = account({ role, editsStillNeeded: 0 });
      expect(out).toContain('Your edits go live right away');
      expect(out).not.toContain('approved edit');
      // A trusted account can't publish on a protected page, and the others can.
      expect(out.includes('except on pages where every change')).toBe(role === 'trusted');
    }
  });

  it('has one link to the moderation pages, with what waits there', () => {
    expect(account()).not.toContain('/admin');
    const says = (extra: Partial<typeof moderation>) => {
      const out = account({ moderation: { ...moderation, ...extra } });
      expect(out.match(/href="\/admin[^"]*"/g)).toEqual(['href="/admin"']);
      return /<h2><a href="\/admin">Moderation<\/a><\/h2>\n(?:<p>([^<]*)<)?/.exec(out)?.[1];
    };
    expect(says({})).toBe('2 edits and one tag are waiting for review.');
    expect(says({ waitingEdits: 1, waitingTags: 0 })).toBe('One edit is waiting for review.');
    expect(says({ waitingEdits: 0, waitingTags: 1200 })).toBe('1,200 tags are waiting for review.');
    expect(says({ waitingEdits: 0, waitingTags: 0 })).toBe('Nothing is waiting for review.');
    expect(says({ waitingPhotos: 1 })).toBe(
      '2 edits, one photo and one tag are waiting for review.',
    );
    expect(says({ waitingPhotos: 1, waitingQuestions: 1, waitingTags: 0 })).toBe(
      '2 edits, one photo and one question are waiting for review.',
    );
    expect(says({ waitingCorrections: 1, waitingTags: 0 })).toBe(
      '2 edits and one photo correction are waiting for review.',
    );
    expect(says({ waitingCorrections: null })).toBeUndefined();
    expect(says({ waitingQuestions: null })).toBeUndefined();
    expect(says({ waitingPhotos: 0, waitingAnswers: 2, waitingTags: 0 })).toBe(
      '2 edits and 2 answers are waiting for review.',
    );
    expect(says({ waitingAnswers: null })).toBeUndefined();
    expect(says({ waitingEdits: null })).toBeUndefined();
    expect(says({ waitingPhotos: null })).toBeUndefined();
    expect(says({ waitingTags: null })).toBeUndefined();
  });

  it('lists the latest edits with their state, and leads to the ones that wait', () => {
    expect(account()).toContain('You have no edits yet.');
    expect(account()).not.toContain('/account/edits');
    const published = { ...ownEdit, id: 'rev-1', slug: 'areas/old-town', status: 'published' };
    const rejected = { ...ownEdit, id: 'rev-2', summary: '', status: 'rejected' };
    const out = account({
      edits: [ownEdit, published, rejected] as AccountView['edits'],
      hasMoreEdits: true,
      waitingEdits: 12,
    });
    expect(out).toContain('<a href="/edit/mill/revisions/rev-3">Mill</a>');
    expect(out).toContain('<a href="/edit/areas/old-town/revisions/rev-1">');
    expect(out).toContain('<p>Added the &lt;hours&gt;</p>');
    const states = [...out.matchAll(/<span class="badge">([^<]+)</g)].map((m) => m[1]);
    expect(states).toEqual(['Waiting for review', 'Published', 'Rejected']);
    expect(out).toContain(
      '<a href="/account/edits?show=waiting">12 edits are waiting for review</a>',
    );
    expect(out).toContain('<a href="/account/edits">All your edits</a>');
    expect(account({ waitingEdits: 1 })).toContain('>One edit is waiting for review<');
  });

  it('has a section of its own to sign out this browser, which clears its drafts', () => {
    const section = /<section id="this-browser">.*?<\/section>/s.exec(account())?.[0] ?? '';
    expect(section).toMatch(/<form [^>]*action="\/logout" data-clear-drafts>/);
    expect(section).toContain('deletes the unsaved drafts');
    expect(section).toContain('name="csrf" value="tok&quot;en"');
    expect(section).not.toContain('sign-out-others');
  });
});

describe('the list of your edits', () => {
  const list = (extra: Partial<OwnEditsView> = {}) =>
    renderOwnEdits(ctx, {
      edits: [ownEdit],
      onlyWaiting: false,
      page: 1,
      hasNext: false,
      ...extra,
    });

  it('switches between all edits and the ones that wait', () => {
    expect(list()).toContain('<h1>Your edits</h1>');
    expect(list()).toContain('<a href="/account/edits?show=waiting">');
    expect(list({ onlyWaiting: true })).toContain('<h1>Your edits waiting for review</h1>');
    expect(list({ onlyWaiting: true })).toContain('<a href="/account/edits">Show all your edits');
  });

  it('links to newer and older edits, and keeps the choice', () => {
    expect(list()).not.toMatch(/Newer edits|Older edits/);
    expect(list({ hasNext: true })).toContain('<a href="/account/edits?page=2">Older edits</a>');
    const middle = list({ onlyWaiting: true, page: 2, hasNext: true });
    expect(middle).toContain('<a href="/account/edits?show=waiting">Newer edits</a>');
    expect(middle).toContain('<a href="/account/edits?show=waiting&amp;page=3">Older edits</a>');
    expect(list({ page: 3 })).toContain('<a href="/account/edits?page=2">Newer edits</a>');
  });

  it('says when it is empty', () => {
    expect(list({ edits: [] })).toContain('You have no edits yet.');
    expect(list({ edits: [], onlyWaiting: true })).toContain('None of your edits are waiting');
    expect(list({ edits: [], page: 9 })).toContain('No more edits.');
  });
});

describe('the form for another name', () => {
  it('starts with the current name, and says what a change does', () => {
    const out = renderNameForm(ctx, { displayName: 'Dot <3', changesPerDay: 5 });
    expect(out).toContain('name="display_name"');
    expect(out).toContain('value="Dot &lt;3"');
    expect(out).toContain('All your edits show the new name, including earlier ones.');
    expect(out).toContain('5 times a day');
  });

  it('keeps what someone typed after a problem, also nothing', () => {
    const out = (typedName: string) =>
      renderNameForm(ctx, { displayName: 'Dot', changesPerDay: 5, typedName, errors: ['No'] });
    expect(out('"X"')).toContain('value="&quot;X&quot;"');
    expect(out('')).toContain('value=""');
  });
});
