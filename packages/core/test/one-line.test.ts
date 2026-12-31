import { describe, expect, it } from 'vitest';
import { oneLine } from '../src/one-line.js';

describe('oneLine', () => {
  it('gives the same when it runs again', () => {
    for (const value of ['Who \u200e dug?', ' \u202e Who\r\n\u2066\tdug? \u200f ', 'Who dug?']) {
      expect(oneLine(value)).toBe('Who dug?');
      expect(oneLine(oneLine(value))).toBe('Who dug?');
    }
  });
});
