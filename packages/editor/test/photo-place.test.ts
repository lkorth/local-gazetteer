import { describe, expect, it } from 'vitest';
import { addressInLine, placePhoto } from '../src/photo-place.js';

/** The text after the insert. `|` in `text` is the caret. */
function insert(text: string): string {
  const caret = text.indexOf('|');
  const value = text.replace('|', '');
  const { at, insert: added } = placePhoto(value, caret < 0 ? null : caret, 'PHOTO');
  return value.slice(0, at) + added + value.slice(at);
}

describe('placePhoto', () => {
  it('makes the photo a paragraph of its own', () => {
    expect(insert('|')).toBe('PHOTO');
    expect(insert('One.|')).toBe('One.\n\nPHOTO');
    expect(insert('|One.')).toBe('PHOTO\n\nOne.');
    expect(insert('One.\n|\nTwo.')).toBe('One.\n\nPHOTO\n\nTwo.');
    expect(insert('One.\n\n|Two.')).toBe('One.\n\nPHOTO\n\nTwo.');
    expect(insert('One.\n\n|\n\nTwo.')).toBe('One.\n\nPHOTO\n\nTwo.');
  });

  it('never splits a line', () => {
    expect(insert('One t|wo.\nThree.')).toBe('One two.\n\nPHOTO\n\nThree.');
    expect(insert('One.\n\nTwo th|ree.')).toBe('One.\n\nTwo three.\n\nPHOTO');
  });

  it('goes to the end if the author never was in the text', () => {
    expect(insert('One.\n')).toBe('One.\n\nPHOTO');
    expect(insert('')).toBe('PHOTO');
    expect(insert('  \n')).toBe('  \nPHOTO');
  });
});

it('addressInLine finds the address at the end of a line for a page', () => {
  const address = `/media/${'a1'.repeat(16)}`;
  expect(addressInLine(`![A mill \\(1901\\)](${address})`)).toBe(address);
  expect(addressInLine('![A mill](/media/a1)')).toBeNull();
});
