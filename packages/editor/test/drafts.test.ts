import { describe, expect, it } from 'vitest';
import type { Draft, DraftStorage } from '../src/drafts.js';
import {
  DraftStore,
  describeAge,
  fieldsOfKind,
  restoredMainPhoto,
  sameFields,
} from '../src/drafts.js';

class MemoryStorage implements DraftStorage {
  readonly items = new Map<string, string>();
  full = false;
  get length() {
    return this.items.size;
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (this.full) throw new Error('QuotaExceededError');
    this.items.set(key, value);
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
}

const draft: Draft = {
  base: 'rev-1',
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

describe('DraftStore', () => {
  it('saves, loads and removes one draft per page', () => {
    const storage = new MemoryStorage();
    const store = new DraftStore(storage);
    expect(store.load('elm-park')).toBeNull();
    expect(store.save('elm-park', draft)).toBe(true);
    expect(store.load('elm-park')).toEqual(draft);
    expect(store.load('other')).toBeNull();
    store.remove('elm-park');
    expect(store.load('elm-park')).toBeNull();
  });

  it('reports a browser that refuses to store the draft', () => {
    const storage = new MemoryStorage();
    storage.full = true;
    expect(new DraftStore(storage).save('elm-park', draft)).toBe(false);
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
      storage.setItem('gazetteer:draft:elm-park', text);
      expect(store.load('elm-park'), text).toBeNull();
      expect(storage.items.has('gazetteer:draft:elm-park')).toBe(false);
    }
  });

  it('deletes every draft and nothing else', () => {
    const storage = new MemoryStorage();
    const store = new DraftStore(storage);
    store.save('a', draft);
    store.save('b', draft);
    storage.setItem('other-app', 'keep');
    expect(store.clearAll()).toBe(2);
    expect([...storage.items.keys()]).toEqual(['other-app']);
  });
});

describe('sameFields', () => {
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
