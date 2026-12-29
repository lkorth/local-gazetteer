import type { GazetteerConfig } from '@local-gazetteer/core';
import { FRONTMATTER_KEYS, validateFrontmatter } from '@local-gazetteer/core';
import { testConfig, testVocabulary } from '@local-gazetteer/core/testing';
import { describe, expect, it } from 'vitest';
import { problemTexts } from '../src/index.js';

const texts = (data: Record<string, unknown>, config: GazetteerConfig = testConfig) => {
  const result = validateFrontmatter(
    { title: 'X', type: 'place', ...data },
    config,
    testVocabulary,
  );
  if (result.ok) throw new Error('The page has no problem');
  return problemTexts(config, result.errors);
};

describe('problemTexts', () => {
  it('names no key of the frontmatter, whatever is wrong with it', () => {
    const long = 'x'.repeat(400);
    const wrong = [
      { title: '' },
      { title: long },
      { type: 'castle' },
      ...[7, 'castle', ['castle'], ['a', 'b', 'c', 'd'], {}, { lat: 1, lng: 1 }, long].flatMap(
        (value) =>
          [...FRONTMATTER_KEYS]
            .filter((key) => !['title', 'type'].includes(key))
            .flatMap((key) =>
              ['place', 'event', 'topic', 'description'].map((type) => ({ type, [key]: value })),
            ),
      ),
      { place_type: 'park', other_place_types: ['castle'] },
      { address: { street: long, locality: long, postal_code: long } },
      { address: { locality: 'Elsewhere' } },
      { location: { lat: 100, lng: 0 } },
    ];
    let count = 0;
    for (const data of wrong) {
      const result = validateFrontmatter(
        { title: 'X', type: 'place', ...data },
        testConfig,
        testVocabulary,
      );
      if (result.ok) continue;
      for (const text of problemTexts(testConfig, result.errors)) {
        // A form has no field for a key that nobody knows.
        if (text.startsWith('Unknown ')) continue;
        count++;
        expect(text, JSON.stringify(data)).toMatch(/^[“A-Z]/);
        expect(text).not.toMatch(/[a-z]_[a-z]|\b(?:lat|lng|slugs?)\b/);
      }
    }
    expect(count).toBeGreaterThan(50);
  });

  it('uses the labels of the instance', () => {
    const labels = {
      ...testConfig.labels,
      area: 'Ward',
      addressLocality: 'Town',
      postalCode: 'ZIP',
    };
    const config = { ...testConfig, labels };
    expect(texts({ area: 'atlantis' }, config)).toEqual([
      '“Ward” has "atlantis", which this site doesn’t have.',
    ]);
    expect(texts({ address: { street: 'A', postal_code: 'x'.repeat(101) } }, config)).toEqual([
      '“ZIP” must be 100 characters or fewer.',
    ]);
    expect(texts({ address: { locality: 'Elsewhere' } }, config)).toEqual([
      'An address needs “Street address”, not only “Town” or “ZIP”.',
    ]);
  });

  it('shows a label as it is, also one with the signs of a replacement', () => {
    for (const area of ['$& and $1', '$$', "$` or $'", 'Ward ($)']) {
      const labels = { ...testConfig.labels, area, addressLocality: area };
      const config = { ...testConfig, labels };
      expect(texts({ area: 'atlantis' }, config)).toEqual([
        `“${area}” has "atlantis", which this site doesn’t have.`,
      ]);
      expect(texts({ address: { street: 'A', locality: 'x'.repeat(101) } }, config)).toEqual([
        `“${area}” must be 100 characters or fewer.`,
      ]);
    }
    expect(texts({ area: '$& $1' })).toEqual([
      '“Neighborhood” has "$& $1", which this site doesn’t have.',
    ]);
  });

  it('keeps a message that names no key', () => {
    expect(
      problemTexts(testConfig, ['This edit changes nothing on the page', '"x" is gone.']),
    ).toEqual(['This edit changes nothing on the page.', '"x" is gone.']);
  });
});
