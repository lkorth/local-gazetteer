/** The part of the Web Storage API that keeps the choice. `localStorage` fits it. */
export type ChoiceStorage = Pick<Storage, 'getItem' | 'setItem'>;

const STORAGE_KEY = 'gazetteer:map-layers';
const HISTORY = 'history';

/**
 * Whether the reader chose on this device before to see the history. The storage comes from a
 * function, because a browser that refuses it can already fail at the first access.
 */
export function readShowsHistory(storage: () => ChoiceStorage): boolean {
  try {
    return storage().getItem(STORAGE_KEY)?.split(' ').includes(HISTORY) ?? false;
  } catch {
    // The map then starts as it does for a new reader.
    return false;
  }
}

export function saveShowsHistory(storage: () => ChoiceStorage, showsHistory: boolean): void {
  try {
    storage().setItem(STORAGE_KEY, showsHistory ? HISTORY : '');
  } catch {
    // The choice still counts until the reader leaves the page.
  }
}
