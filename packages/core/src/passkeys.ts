/**
 * Rules for passkeys (decision 0019). The server stores them and checks the signatures. These
 * rules decide where passkeys work, how long a challenge lasts and what a name can be.
 */

/**
 * How long a browser has to answer a challenge, which works once. The WebAuthn specification
 * recommends 5 to 10 minutes when the person has to enter a PIN.
 */
export const PASSKEY_CHALLENGE_TTL_MS = 5 * 60 * 1000;

/** The most passkeys of one account. The browser gets the whole list when it makes another one. */
export const MAX_PASSKEYS = 20;

export const MAX_PASSKEY_NAME_LENGTH = 40;
/** The name of a passkey that its owner gave none. */
export const DEFAULT_PASSKEY_NAME = 'Passkey';

/** A passkey as its owner sees it. */
export interface Passkey {
  /** Our own random id, for links and forms. It says nothing about the key. */
  id: string;
  name: string;
  /** The host name that the browser made the passkey for. It works at no other one. */
  relyingPartyId: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** The site as WebAuthn knows it. */
export interface RelyingParty {
  /** The host name. A passkey belongs to it for good. */
  id: string;
  /** The only origin whose answers count. */
  origin: string;
}

/**
 * The relying party of an origin, or null if passkeys cannot work there. Browsers offer them only
 * over HTTPS and on localhost, and never for an IP address.
 */
export function relyingPartyOf(origin: string): RelyingParty | null {
  const { protocol, hostname } = new URL(origin);
  const isLocalhost = hostname === 'localhost' || hostname.endsWith('.localhost');
  if (protocol !== 'https:' && !(protocol === 'http:' && isLocalhost)) return null;
  // The URL parser writes every IPv4 address as four numbers, and IPv6 in brackets.
  if (hostname.startsWith('[') || /^\d+(?:\.\d+){3}$/.test(hostname)) return null;
  return { id: hostname, origin };
}

/** The name as it is stored. An empty one gets the default. */
export function normalizePasskeyName(input: string): string {
  return input.trim() || DEFAULT_PASSKEY_NAME;
}

/** Problems with the name of a passkey. An empty list means it is valid. */
export function checkPasskeyName(input: string): string[] {
  const name = normalizePasskeyName(input);
  if (name.length > MAX_PASSKEY_NAME_LENGTH)
    return [`the name of a passkey has at most ${MAX_PASSKEY_NAME_LENGTH} characters`];
  // It is also in an email, where a line break or an invisible character could mislead.
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name))
    return ['the name of a passkey cannot contain invisible characters'];
  return [];
}

/**
 * Whether the signature counter of a passkey is as expected. A security key counts its
 * signatures, so a number that does not rise can mean that a copy of the key exists. Passkeys
 * that sync between devices always send 0.
 */
export function isCounterPlausible(stored: number, received: number): boolean {
  return (stored === 0 && received === 0) || received > stored;
}
