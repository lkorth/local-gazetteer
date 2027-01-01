import { beforeEach, describe, expect, it } from 'vitest';
import type { DraftForm } from '../src/draft-session.js';
import { DraftSession, removeArrived } from '../src/draft-session.js';
import type { DraftStart } from '../src/drafts.js';
import { DraftStore } from '../src/drafts.js';
import { MemoryStorage } from './memory-storage.js';

const SLUG = 'elm-park';
const R1: DraftStart = { base: 'r1', waiting: '' };
const R2: DraftStart = { base: 'r2', waiting: '' };

let storage: MemoryStorage;
let store: DraftStore;
let minutes: number;

beforeEach(() => {
  storage = new MemoryStorage();
  store = new DraftStore(storage);
  minutes = 0;
});

/** A tab with the editor open. `body` is the text that the server put into the form. */
function openTab(
  start: DraftStart,
  body: string,
  { isUnsaved = false, isMerged = false, sent = new MemoryStorage() } = {},
) {
  let fields: Record<string, string> = { body, edit_summary: '' };
  let formStart = start;
  const form: DraftForm = {
    read: () => ({ ...fields }),
    write: (values) => (fields = { ...fields, ...values }),
    setStart: (value) => (formStart = value),
    kindsOf: () => undefined,
  };
  const now = () => new Date(Date.UTC(2026, 5, 1, 12, minutes++));
  const session = new DraftSession(SLUG, start, isUnsaved, form, store, sent, now, isMerged);
  return {
    session,
    sent,
    type(text: string, name = 'body') {
      fields[name] = text;
      session.isDirty = true;
    },
    text: () => fields.body,
    start: () => formStart,
    offered: () => session.offers.map(({ draft }) => draft.fields.body),
    offer: (text: string) => session.offers.find(({ draft }) => draft.fields.body === text)!,
  };
}

const stored = () => store.list(SLUG).map(({ draft }) => draft.fields.body);

/** Leaves a draft with this text, as a tab that was closed. */
function leaveDraft(text: string, start = R1) {
  const tab = openTab(start, 'Green.');
  tab.type(text);
  tab.session.save();
}

describe('typing while drafts are offered', () => {
  it('keeps each draft until the author decides', () => {
    leaveDraft('Old.');
    const tab = openTab(R1, 'Green.');
    tab.type('New.');
    tab.session.save();
    expect(stored()).toEqual(['New.', 'Old.']);

    tab.session.restore(tab.offer('Old.'));
    expect(tab.text()).toBe('Old.');
    expect(tab.offered()).toEqual(['New.']);
    tab.session.discard(tab.offer('New.'));
    expect(stored()).toEqual(['Old.']);
  });

  it('keeps the age of a draft that did not change', () => {
    leaveDraft('Old.');
    leaveDraft('Older.');
    const [, before] = store.list(SLUG);
    const tab = openTab(R1, 'Green.');
    tab.session.restore(tab.offer('Old.'));
    tab.session.restore(tab.offer('Older.'));
    expect(store.list(SLUG)[1]).toEqual(before);
    expect(tab.offered()).toEqual(['Old.']);
  });

  it('removes the copy if the author typed the same as the draft', () => {
    leaveDraft('Old.');
    const tab = openTab(R1, 'Green.');
    tab.type('Old.');
    tab.session.restore(tab.offer('Old.'));
    expect(tab.offered()).toEqual([]);
    expect(stored()).toEqual(['Old.']);
  });

  it('starts from a clean form after a reset', () => {
    const tab = openTab(R1, 'Green.');
    tab.type('New.');
    tab.session.save();
    tab.session.reset();
    expect(tab.session.isDirty).toBe(false);
    expect(stored()).toEqual([]);
  });
});

describe('publishing', () => {
  it('removes the draft that arrived and the offered ones', () => {
    leaveDraft('Old.');
    const tab = openTab(R1, 'Green.');
    tab.type('New.');
    tab.session.publish();
    expect(stored()).toEqual(['New.', 'Old.']);
    removeArrived(store, tab.sent, SLUG);
    expect(stored()).toEqual([]);
  });

  it('never removes what another tab sent', () => {
    const a = openTab(R1, 'Green.');
    const b = openTab(R1, 'Green.');
    a.type('A.');
    a.session.publish();
    b.type('B.');
    b.session.publish();
    // The answer to the first tab comes last. The edit of the second one can still fail.
    removeArrived(store, a.sent, SLUG);
    expect(stored()).toEqual(['B.']);
  });

  it('keeps what the author typed after they pressed the button', () => {
    const tab = openTab(R1, 'Green.');
    tab.type('Sent.');
    tab.session.publish();
    tab.type('Sent. And more.');
    tab.session.save();
    removeArrived(store, tab.sent, SLUG);
    expect(stored()).toEqual(['Sent. And more.']);
  });

  it('removes nothing without a draft that this tab sent', () => {
    leaveDraft('Old.');
    removeArrived(store, new MemoryStorage(), SLUG);
    expect(stored()).toEqual(['Old.']);
  });

  it('removes them when the editor opens with the published text', () => {
    leaveDraft('Old.');
    const tab = openTab(R1, 'Green.');
    tab.type('New.');
    tab.session.publish();
    expect(openTab(R2, 'New.').offered()).toEqual([]);
    expect(stored()).toEqual([]);
  });

  it.each([
    ['of the published text', R1],
    ['of an edit that waits', { base: 'r1', waiting: 'w1' }],
  ])('keeps the offered draft after a failed publish %s without a change', (_, start) => {
    leaveDraft('Important.');
    const tab = openTab(start, 'Green.');
    tab.type('Why', 'edit_summary');
    tab.session.publish();
    // The request failed, so the form starts from the same as before.
    expect(openTab(start, 'Green.').offered()).toEqual(['Important.']);
    expect(stored()).toEqual(['Important.']);
  });

  it('finds the draft of a form that the server shows again', () => {
    leaveDraft('Old.');
    const tab = openTab(R1, 'Green.');
    tab.type('New.');
    tab.session.publish();
    const again = openTab(R2, 'New.', { isUnsaved: true, sent: tab.sent });
    expect(again.session.isDirty).toBe(true);
    expect(again.offered()).toEqual(['Old.']);
    again.session.publish();
    removeArrived(store, again.sent, SLUG);
    expect(stored()).toEqual([]);
  });

  it('goes on with the draft that it sent when the text has the changes of both', () => {
    leaveDraft('Old.');
    const tab = openTab(R1, 'Green.');
    tab.type('Mine.');
    tab.session.publish();
    const merged = { isUnsaved: true, isMerged: true, sent: tab.sent };
    const again = openTab(R2, 'Theirs. Mine.', merged);
    expect(again.offered()).toEqual(['Old.']);
    expect(stored()).toEqual(['Theirs. Mine.', 'Old.']);
    // Another tab didn't send anything, so it can't say where the text came from.
    const other = openTab(R2, 'Theirs. Also.', { ...merged, sent: new MemoryStorage() });
    expect(other.offered()).toEqual(['Theirs. Mine.', 'Old.']);
  });

  it('has nothing to save when the browser shows the page again after the edit arrived', () => {
    const tab = openTab(R1, 'Green.');
    tab.type('New.');
    tab.session.publish();
    tab.session.comeBack();
    expect(tab.session.isDirty).toBe(true);
    removeArrived(store, tab.sent, SLUG);
    tab.session.comeBack();
    expect(tab.session.isDirty).toBe(false);
  });

  it('works without a storage of the tab', () => {
    const sent = new MemoryStorage();
    sent.full = true;
    const tab = openTab(R1, 'Green.', { sent });
    tab.type('New.');
    tab.session.publish();
    expect(stored()).toEqual(['New.']);
  });
});

describe('a full storage', () => {
  it('keeps the stored text of the form when the author restores the draft that they retyped', () => {
    leaveDraft('Offered.');
    const tab = openTab(R1, 'Green.');
    tab.type('Important.');
    tab.session.save();
    storage.full = true;
    tab.type('Offered.');
    tab.session.restore(tab.offer('Offered.'));
    expect(stored()).toEqual(['Important.', 'Offered.']);
    expect(tab.offered()).toEqual(['Important.']);
  });

  it('offers the text that it could not store, and the older one', () => {
    leaveDraft('Offered.');
    const tab = openTab(R1, 'Green.');
    tab.type('First.');
    tab.session.save();
    storage.full = true;
    tab.type('First. Second.');
    tab.session.restore(tab.offer('Offered.'));
    expect(tab.session.isSaved).toBe(true);
    expect(tab.offered()).toEqual(['First. Second.', 'First.']);

    // The text without a place comes back, and the stored one keeps its place.
    tab.session.restore(tab.offer('First. Second.'));
    expect(tab.session.isSaved).toBe(false);
    expect(tab.offered()).toEqual(['Offered.', 'First.']);
    tab.session.discard(tab.offer('Offered.'));
    expect(stored()).toEqual(['First.']);
    storage.full = false;
    tab.session.save();
    expect(stored()).toEqual(['First. Second.', 'First.']);
  });

  it('still has unsaved text after a publish that it could not store', () => {
    storage.full = true;
    const tab = openTab(R1, 'Green.');
    tab.type('New.');
    tab.session.publish();
    expect(tab.session).toMatchObject({ isDirty: true, isSaved: false });
  });
});

describe('what a draft started from', () => {
  it('goes back into the form, and the start of the page stays known', () => {
    leaveDraft('Old.', R1);
    leaveDraft('Newer.', R2);
    const tab = openTab(R2, 'Green.');
    tab.session.restore(tab.offer('Old.'));
    expect(tab.start()).toEqual(R1);
    expect(tab.session.loaded).toEqual(R2);
  });

  it('stays what it was if the page has newer changes that the draft lacks', () => {
    leaveDraft('Mine.', { base: 'r1', waiting: 'w1' });
    const tab = openTab({ base: 'r2', waiting: 'w1' }, 'Sent.');
    tab.session.restore(tab.offer('Mine.'));
    expect(tab.start()).toEqual({ base: 'r1', waiting: 'w1' });
  });
});

describe('a sign-out in another tab', () => {
  it('removes the draft, and nothing brings it back', () => {
    leaveDraft('Old.');
    const tab = openTab(R1, 'Green.');
    tab.type('New.');
    tab.session.save();
    store.clearAll();
    // Saved in the moment before the tab heard about it.
    tab.type('New and late.');
    tab.session.save();
    tab.session.signOut();
    tab.type('Newer.');
    tab.session.save();
    expect(stored()).toEqual([]);
    expect(tab.offered()).toEqual([]);
    expect(tab.session).toMatchObject({ isDirty: true, isSaved: false });
  });
});
