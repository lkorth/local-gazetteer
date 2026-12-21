import { describe, expect, it } from 'vitest';
import { fnv1a } from '../src/index.js';

describe('fnv1a', () => {
  it('is deterministic and 8 hex characters long', () => {
    expect(fnv1a('hello')).toBe(fnv1a('hello'));
    expect(fnv1a('hello')).toMatch(/^[0-9a-f]{8}$/);
  });

  it('matches the published FNV-1a test vectors', () => {
    expect(fnv1a('')).toBe('811c9dc5');
    expect(fnv1a('a')).toBe('e40c292c');
    expect(fnv1a('foobar')).toBe('bf9cf968');
  });
});
