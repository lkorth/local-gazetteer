import { ENTRY_PREFIXES } from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import { ENTRY_PARAM, SLUG_PARAM } from '../src/slug-param.js';

describe('SLUG_PARAM', () => {
  it('names the same entry prefixes as core', () => {
    const prefixes = /\(\?:\(\?:([a-z|]+)\)\/\)\?/.exec(SLUG_PARAM)?.[1]?.split('|');
    expect(prefixes).toEqual([...ENTRY_PREFIXES]);
  });
});

describe('ENTRY_PARAM', () => {
  it('names the same entry prefixes as core', () => {
    const prefixes = /\(\?:([a-z|]+)\)\//.exec(ENTRY_PARAM)?.[1]?.split('|');
    expect(prefixes).toEqual([...ENTRY_PREFIXES]);
  });
});
