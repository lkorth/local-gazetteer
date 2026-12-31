import { describe, expect, it } from 'vitest';
import type { Draft } from '../src/drafts.js';
import {
  DraftStore,
  describeAge,
  fieldsOfKind,
  newWords,
  restoredMainPhoto,
  sameFields,
  startNote,
} from '../src/drafts.js';
import { MemoryStorage } from './memory-storage.js';

const draft: Draft = {
  base: 'rev-1',
  waiting: '',
  fields: { title: 'Elm Park', body: 'Green.' },
  savedAt: '2026-06-01T12:00:00.000Z',
};

describe('fieldsOfKind', () => {
  const kinds: Record<string, string> = {
    place_type: 'place',
    event_category_1: 'event event-series',
  };
  const all = { title: 'Fair', place_type: 'park', event_category_1: 'festival' };
  const of = (type: string) => fieldsOfKind({ ...all, type }, (name) => kinds[name]);

  it('leaves out what the server does not store for the chosen kind', () => {
    expect(of('place')).toEqual({ title: 'Fair', type: 'place', place_type: 'park' });
    expect(of('event-series')).toEqual({
      title: 'Fair',
      type: 'event-series',
      event_category_1: 'festival',
    });
    expect(of('topic')).toEqual({ title: 'Fair', type: 'topic' });
    expect(fieldsOfKind(all, (name) => kinds[name])).toEqual({ title: 'Fair' });
  });
});

const KEY = 'gazetteer:draft:elm-park';
const minute = (n: number) => `2026-06-01T12:${String(n).padStart(2, '0')}:00.000Z`;
const typed = (body: string, at: number): Draft => ({
  ...draft,
  fields: { ...draft.fields, body },
  savedAt: minute(at),
});

describe('DraftStore', () => {
  it('saves, changes and removes the draft of a page', () => {
    const storage = new MemoryStorage();
    const store = new DraftStore(storage);
    expect(store.list('elm-park')).toEqual([]);
    const first = store.save('elm-park', draft, null);
    expect(store.list('elm-park')).toEqual([{ key: KEY, draft }]);
    const second = store.save('elm-park', typed('Greener.', 1), first);
    expect(store.list('elm-park')).toEqual([{ key: KEY, draft: typed('Greener.', 1) }]);
    expect(store.list('elm')).toEqual([]);
    expect(store.list('other')).toEqual([]);
    store.remove(second!);
    expect(storage.items.size).toBe(0);
  });

  it('never saves over a draft that the form did not save or restore', () => {
    const store = new DraftStore(new MemoryStorage());
    store.save('elm-park', draft, null);
    const mine = store.save('elm-park', typed('New words.', 1), null);
    store.save('elm-park', typed('More new words.', 2), mine);
    expect(store.list('elm-park').map((s) => s.draft.fields.body)).toEqual([
      'More new words.',
      'Green.',
    ]);
    // The number of a page never reaches the drafts of another one.
    expect(store.list('elm-park/2')).toEqual([]);
  });

  it('keeps the drafts of two tabs apart, also after one restored that of the other', () => {
    const store = new DraftStore(new MemoryStorage());
    const tabA = store.save('elm-park', typed('A', 1), null)!;
    const [offered] = store.list('elm-park');
    const tabB = store.save('elm-park', typed('A, then B', 2), offered!)!;
    const again = store.save('elm-park', typed('A, more', 3), tabA)!;
    expect(again.key).not.toBe(tabB.key);
    expect(store.list('elm-park').map((s) => s.draft.fields.body)).toEqual([
      'A, more',
      'A, then B',
    ]);
    // What a tab saw before the other one changed it is not its own to remove.
    store.remove(offered!);
    expect(store.list('elm-park')).toHaveLength(2);
    store.remove(tabB);
    expect(store.list('elm-park')).toEqual([again]);
  });

  it('removes a sent draft with the ones that its author left alone, but no newer one', () => {
    const store = new DraftStore(new MemoryStorage());
    const old = store.save('elm-park', typed('Old', 1), null)!;
    const tab = store.save('elm-park', typed('Another tab', 2), null)!;
    const sentOver = Object.fromEntries([old, tab].map((s) => [s.key, s.draft.savedAt]));
    const sent = store.save('elm-park', { ...typed('Sent', 3), sentOver }, null)!;
    const newer = store.save('elm-park', typed('Another tab goes on', 4), tab)!;
    expect(store.list('elm-park')).toContainEqual(sent);
    store.removeSent(sent);
    expect(store.list('elm-park')).toEqual([newer]);
    // Without the note, a draft goes alone.
    const plain = store.save('elm-park', typed('Plain', 5), null)!;
    store.removeSent(plain);
    expect(store.list('elm-park')).toEqual([newer]);
  });

  it('reads the draft of an earlier version of the script', () => {
    const storage = new MemoryStorage();
    storage.setItem(
      KEY,
      '{"base":"rev-1","fields":{"title":"Elm Park","body":"Green."},"savedAt":"2026-06-01T12:00:00.000Z"}',
    );
    expect(new DraftStore(storage).list('elm-park')).toEqual([{ key: KEY, draft }]);
  });

  it('reports a browser that refuses to store the draft, and keeps the last one', () => {
    const storage = new MemoryStorage();
    const store = new DraftStore(storage);
    const held = store.save('elm-park', draft, null);
    storage.full = true;
    expect(store.save('elm-park', typed('Too much', 1), held)).toBeNull();
    expect(store.save('elm-park', typed('Too much', 1), null)).toBeNull();
    expect(store.list('elm-park')).toEqual([held]);
  });

  it('drops a damaged draft', () => {
    const storage = new MemoryStorage();
    const store = new DraftStore(storage);
    for (const text of [
      'not json',
      'null',
      '{"base":1,"savedAt":"x","fields":{}}',
      '{"base":"r","savedAt":"x"}',
      '{"base":"r","savedAt":"x","fields":null}',
      '{"base":"r","savedAt":"x","fields":{"body":5}}',
    ]) {
      storage.setItem(KEY, text);
      expect(store.list('elm-park'), text).toEqual([]);
      expect(storage.items.has(KEY)).toBe(false);
    }
  });

  it('deletes every draft at sign-out and nothing else', () => {
    const storage = new MemoryStorage();
    const store = new DraftStore(storage);
    store.save('elm-park', draft, null);
    store.save('elm-park', draft, null);
    store.save('areas/old-town', draft, null);
    storage.setItem('something-else', 'stays');
    expect(store.clearAll()).toBe(3);
    expect([...storage.items.keys()]).toEqual(['something-else']);
    storage.full = true;
    expect(store.clearAll()).toBe(0);
  });
});

describe('newWords', () => {
  it('quotes the first line that the page does not have', () => {
    expect(newWords('Green.\r\n\r\nBy the pond.\r\nMore.', 'Green.\n')).toBe('By the pond.');
    expect(newWords('Green.', ' Green. ')).toBe('');
    expect(newWords(undefined, 'Green.')).toBe('');
    expect(newWords(`${'word '.repeat(12)}end`)).toBe(`${'word '.repeat(12).trim()}…`);
  });
});

describe('startNote', () => {
  const at = (base: string, waiting = '') => ({ base, waiting });

  it('says nothing if the draft started from the text in the form', () => {
    expect(startNote(at('r1'), at('r1'))).toBe('');
    expect(startNote(at('r1', 'w1'), at('r1', 'w1'))).toBe('');
    // A reviewer approved the edit, so it is the published page now.
    expect(startNote(at('r1', 'w1'), at('w1'))).toBe('');
  });

  it('says that the page changed', () => {
    expect(startNote(at('r1'), at('r2'))).toContain('Someone changed the page');
    expect(startNote(at('new'), at('r1', 'w1'))).toContain('Someone changed the page');
  });

  it('tells a draft from the published text apart from one of the edit that waits', () => {
    for (const from of [at('r1'), at('r1', 'w0')])
      expect(startNote(from, at('r1', 'w1'))).toContain('before you sent your edit');
    expect(startNote(at('r1', 'w1'), at('w1', 'w2'))).toContain('before you sent your edit');
    expect(startNote(at('r1', 'w1'), at('r1'))).toContain('isn’t waiting for review any more');
  });
});

describe('sameFields', () => {
  it('compares coordinates as the numbers that the server stores', () => {
    expect(sameFields({ lat: '40.00', lng: ' -100.10' }, { lat: '40', lng: '-100.1' })).toBe(true);
    expect(sameFields({ lat: '40.01' }, { lat: '40' })).toBe(false);
    expect(sameFields({ lat: '' }, { lat: '0' })).toBe(false);
    expect(sameFields({ lat: 'north' }, { lat: 'north' })).toBe(true);
  });

  it('compares as the server stores the page', () => {
    expect(
      sameFields({ body: 'x', edit_summary: 'Fixed it' }, { body: 'x', edit_summary: '' }),
    ).toBe(true);
    expect(sameFields({ tags: 'Cash-Only,  breakfast' }, { tags: 'breakfast, cash-only' })).toBe(
      true,
    );
    expect(sameFields({ body: '\n\nText\n\n' }, { body: 'Text' })).toBe(true);
    expect(sameFields({ body: '    code' }, { body: 'code' })).toBe(false);
    expect(sameFields({ summary: ' One\r\nline ' }, { summary: 'One line' })).toBe(true);
  });

  it('leaves out the ticked questions, whose boxes are gone after the edit', () => {
    expect(sameFields({ body: 'x', answers_0123: '1' }, { body: 'x' })).toBe(true);
    expect(sameFields({ body: 'x', answers_0123: '1' }, { body: 'y' })).toBe(false);
  });

  it('compares the other place types as a set without the primary one', () => {
    const a = { place_type: 'cafe', other_place_type_1: 'bar', other_place_type_2: 'bakery' };
    const b = {
      place_type: 'cafe',
      other_place_type_1: '',
      other_place_type_2: 'bakery',
      other_place_type_3: 'bar',
      other_place_type_4: 'cafe',
    };
    expect(sameFields(a, b)).toBe(true);
    expect(sameFields(a, { place_type: 'cafe', other_place_type_1: 'bar' })).toBe(false);
    expect(sameFields({ place_type: 'cafe' }, { place_type: 'cafe', other_place_type_1: '' })).toBe(
      true,
    );
  });

  it('compares the event categories as a set', () => {
    const a = { event_category_1: 'festival', event_category_2: 'meeting' };
    const b = { event_category_1: 'meeting', event_category_2: '', event_category_3: 'festival' };
    expect(sameFields(a, b)).toBe(true);
    expect(sameFields(a, { event_category_1: 'festival' })).toBe(false);
  });

  it('compares field text, ignoring line ends and missing fields that are empty', () => {
    expect(sameFields({ body: 'a\r\nb' }, { body: 'a\nb' })).toBe(true);
    expect(sameFields({ body: 'a', title: '' }, { body: 'a' })).toBe(true);
    expect(sameFields({ body: 'a' }, { body: 'b' })).toBe(false);
    expect(sameFields({ title: 'x' }, {})).toBe(false);
  });
});

describe('describeAge', () => {
  const now = new Date('2026-06-01T12:00:00.000Z');
  it.each([
    ['2026-06-01T12:00:30.000Z', 'just now'],
    ['2026-06-01T11:59:30.000Z', 'just now'],
    ['not a date', 'just now'],
    ['2026-06-01T11:59:00.000Z', '1 minute ago'],
    ['2026-06-01T11:15:00.000Z', '45 minutes ago'],
    ['2026-06-01T10:00:00.000Z', '2 hours ago'],
    ['2026-05-31T11:00:00.000Z', '1 day ago'],
    ['2026-05-28T12:00:00.000Z', '4 days ago'],
  ])('describes %s as %s', (savedAt, expected) => {
    expect(describeAge(savedAt, now)).toBe(expected);
  });
});

describe('the main photo in a draft', () => {
  const id = 'a1'.repeat(16);
  const same = (a: Record<string, string>, b: Record<string, string>) => sameFields(a, b);

  it('is the same whether someone chose it or pasted it', () => {
    const chosen = { main_photo: `/media/${id}`, main_photo_address: '' };
    expect(same(chosen, { main_photo: '', main_photo_address: `![x](/media/${id})` })).toBe(true);
    expect(same(chosen, { main_photo: '', main_photo_address: '' })).toBe(false);
  });

  it('is what the field says, if both say something', () => {
    const pasted = { main_photo: `/media/${'b2'.repeat(16)}`, main_photo_address: id };
    expect(same(pasted, { main_photo: `/media/${id}` })).toBe(true);
  });

  it('is nothing in a draft from before the field existed', () => {
    expect(same({}, { main_photo: '', main_photo_address: '' })).toBe(true);
    expect(same({ main_photo_address: 'the mill' }, {})).toBe(false);
  });

  it('is no photo if more than an id follows the address', () => {
    const wrong = { main_photo_address: `/media/${id}_extra` };
    expect(same({ main_photo: `/media/${id}` }, wrong)).toBe(false);
  });

  describe('comes back', () => {
    const [mine, published] = [`/media/${id}`, `/media/${'b2'.repeat(16)}`];
    const restored = (fields: Record<string, string>) => restoredMainPhoto(fields, ['', published]);

    it('as the choice, with the text of the field next to it', () => {
      const fields = { main_photo: published, main_photo_address: 'the mill' };
      expect(restored(fields)).toEqual({ chosen: published, isNew: false, pasted: 'the mill' });
      expect(restored({ main_photo: '' })).toEqual({ chosen: '', isNew: false, pasted: '' });
    });

    it('as a new option if the form does not have it', () => {
      expect(restored({ main_photo: mine, main_photo_address: '' })).toEqual({
        chosen: mine,
        isNew: true,
        pasted: '',
      });
    });

    it('in the field if it is no address, and nothing else stays chosen', () => {
      expect(restored({ main_photo: 'x' })).toEqual({ chosen: '', isNew: false, pasted: 'x' });
    });

    it('not at all from a draft that never had one', () => {
      expect(restored({ title: 'Mill' })).toBeNull();
    });
  });
});
