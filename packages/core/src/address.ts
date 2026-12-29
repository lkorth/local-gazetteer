import type { GazetteerConfig } from './config.js';

/**
 * The postal address of a place, as its page stores it. A page leaves out what is the same for
 * the whole site: the configuration has it (decision 0015).
 */
export interface Address {
  /** The street and the number, and a unit if there is one, on one line. */
  street: string;
  /** Only if it differs from the one in the configuration. */
  locality?: string;
  /** Only if it differs from the one in the configuration. */
  postalCode?: string;
}

/** An address with the parts that the configuration adds. */
export interface FullAddress extends Address {
  locality: string;
  region?: string;
  country?: string;
}

/** Longest part of an address, in characters. */
export const MAX_ADDRESS_PART_LENGTH = 100;

/** The locality of an address that names none. */
export function sharedAddressLocality(config: GazetteerConfig): string {
  return config.address?.locality ?? config.locality.name;
}

/** What readers see at the end of an address that names only a street, for `searchMatchExpression`. */
export function sharedAddressParts(config: GazetteerConfig): string[] {
  const { region, postalCode } = config.address ?? {};
  return [sharedAddressLocality(config), region, postalCode].filter((part) => part !== undefined);
}

export function fullAddress(address: Address, config: GazetteerConfig): FullAddress {
  const shared = config.address ?? {};
  const sharedLocality = sharedAddressLocality(config);
  const locality = address.locality ?? sharedLocality;
  // The shared postal code belongs to the shared locality, so another locality does not get it.
  const isShared = locality.toLowerCase() === sharedLocality.toLowerCase();
  const postalCode = address.postalCode ?? (isShared ? shared.postalCode : undefined);
  return {
    street: address.street,
    locality,
    ...(shared.region ? { region: shared.region } : {}),
    ...(postalCode ? { postalCode } : {}),
    ...(shared.country ? { country: shared.country } : {}),
  };
}

/** The lines of an address for readers. The country is left out, because every reader knows it. */
export function addressLines(address: Address, config: GazetteerConfig): string[] {
  const { street, locality, region, postalCode } = fullAddress(address, config);
  const end = [region, postalCode].filter(Boolean).join(' ');
  return [street, end ? `${locality}, ${end}` : locality];
}

export function sameAddress(a: Address | undefined, b: Address | undefined): boolean {
  return a?.street === b?.street && a?.locality === b?.locality && a?.postalCode === b?.postalCode;
}

/** Reads `address` from frontmatter. */
export function parseAddress(value: unknown): { address?: Address; errors: string[] } {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return { errors: ['address must have a street, and can have a locality and a postal_code'] };
  const errors: string[] = [];
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw))
    if (!['street', 'locality', 'postal_code'].includes(key))
      errors.push(`unknown address key "${key}"`);

  const part = (key: string): string | undefined => {
    const text = raw[key];
    if (text === undefined) return undefined;
    // YAML reads 01234 as the number 1234, so a number may have lost its first digit already.
    if (typeof text !== 'string') {
      errors.push(`address ${key} must be text, so put a number in quotes`);
      return undefined;
    }
    const line = text.replace(/\s+/g, ' ').trim();
    if (line.length > MAX_ADDRESS_PART_LENGTH)
      errors.push(`address ${key} must be ${MAX_ADDRESS_PART_LENGTH} characters or fewer`);
    return line || undefined;
  };
  const street = part('street');
  const locality = part('locality');
  const postalCode = part('postal_code');
  if (errors.length) return { errors };
  if (!street) return { errors: ['address needs a street'] };
  return {
    address: {
      street,
      ...(locality ? { locality } : {}),
      ...(postalCode ? { postalCode } : {}),
    },
    errors,
  };
}
