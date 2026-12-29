import { describe, expect, it } from 'vitest';
import type { GazetteerConfig } from '../src/index.js';
import {
  MAX_ADDRESS_PART_LENGTH,
  addressLines,
  formatPageSource,
  fullAddress,
  parsePageSource,
  sharedAddressParts,
  validateConfig,
  validateFrontmatter,
} from '../src/index.js';
import { testConfig, testVocabulary } from '../src/testing/index.js';

const shared: GazetteerConfig = {
  ...testConfig,
  address: { region: 'XX', postalCode: '00000', country: 'US' },
};
const street = '112 Hill Street';

describe('fullAddress and addressLines', () => {
  it('add what the configuration has', () => {
    expect(validateConfig(shared)).toEqual([]);
    expect(fullAddress({ street }, shared)).toEqual({
      street,
      locality: 'Anytown',
      region: 'XX',
      postalCode: '00000',
      country: 'US',
    });
    expect(addressLines({ street }, shared)).toEqual([street, 'Anytown, XX 00000']);
  });

  it('work without any configuration', () => {
    expect(fullAddress({ street }, testConfig)).toEqual({ street, locality: 'Anytown' });
    expect(addressLines({ street }, testConfig)).toEqual([street, 'Anytown']);
    expect(sharedAddressParts(testConfig)).toEqual(['Anytown']);
    expect(addressLines({ street, postalCode: '00001' }, testConfig)).toEqual([
      street,
      'Anytown, 00001',
    ]);
  });

  it('prefer the postal locality of the configuration over the name of the locality', () => {
    const config = { ...shared, address: { ...shared.address, locality: 'Anytown Station' } };
    expect(addressLines({ street }, config)[1]).toBe('Anytown Station, XX 00000');
    expect(sharedAddressParts(config)).toEqual(['Anytown Station', 'XX', '00000']);
  });

  it('give the shared postal code to a page that names the shared locality', () => {
    expect(addressLines({ street, locality: 'anytown' }, shared)[1]).toBe('anytown, XX 00000');
  });

  it('do not give the shared postal code to another locality', () => {
    expect(addressLines({ street, locality: 'Otherville' }, shared)[1]).toBe('Otherville, XX');
    expect(addressLines({ street, locality: 'Otherville', postalCode: '00002' }, shared)[1]).toBe(
      'Otherville, XX 00002',
    );
  });
});

describe('address in frontmatter', () => {
  const check = (address: unknown, type = 'place') =>
    validateFrontmatter({ title: 'A', type, address }, testConfig, testVocabulary);

  it('is read, with spaces and line breaks made even', () => {
    const result = check({ street: ' 112  Hill\nStreet ', locality: '', postal_code: '00001' });
    expect(result).toMatchObject({ ok: true, value: { address: { street, postalCode: '00001' } } });
    expect(result.ok && result.value.address).not.toHaveProperty('locality');
  });

  it.each([
    { street, locality: 'Otherville', postalCode: '01234' },
    { street, postalCode: '12345' },
    { street: '12 Hill Street #4: "Back", [upstairs]', locality: 'yes' },
    { street: '12' },
    { street: `${'12 Long '.repeat(12)}Road` },
  ])('comes back the same after a page is written and read: %o', (address) => {
    const source = formatPageSource({ title: 'A', type: 'place', tags: [], address }, 'Text');
    const parsed = parsePageSource(source, testConfig, testVocabulary);
    expect(parsed.ok && parsed.value.frontmatter.address).toEqual(address);
  });

  it.each([
    ['text', '112 Hill Street', 'address must have a street'],
    ['null', null, 'address must have a street'],
    ['a list', [street], 'address must have a street'],
    ['no street', { postal_code: '00001' }, 'address needs a street'],
    ['a blank street', { street: ' ' }, 'address needs a street'],
    ['an unknown key', { street, zip: '00001' }, 'unknown address key "zip"'],
    ['a number', { street, postal_code: 1234 }, 'postal_code must be text, so put a number in'],
    [
      'a long part',
      { street: 'x'.repeat(MAX_ADDRESS_PART_LENGTH + 1) },
      `street must be ${MAX_ADDRESS_PART_LENGTH} characters or fewer`,
    ],
  ])('is refused with %s', (_, address, message) => {
    const result = check(address);
    expect(result.ok ? [] : result.errors).toEqual([expect.stringContaining(message)]);
  });

  it('is refused on a page that is no place', () => {
    expect(check({ street }, 'person-or-group')).toEqual({
      ok: false,
      errors: ['address is only allowed on place pages'],
    });
  });
});
