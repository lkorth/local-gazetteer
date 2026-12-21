/**
 * Rules for accounts, sign-in links and sessions. The server stores the records and sends
 * the email. These rules decide what is valid.
 */

/** How long a session lasts after sign-in. */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** How long a sign-in link works. It also works only once. */
export const SIGN_IN_TOKEN_TTL_MS = 15 * 60 * 1000;
/** Sign-in links one email address can request per hour. */
export const SIGN_IN_LINKS_PER_HOUR = 10;

const MAX_EMAIL_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:".]+$/;
const MIN_NAME_LENGTH = 2;
const MAX_NAME_LENGTH = 40;

/** The address in a standard form, or null if it is not a plausible email address. */
export function normalizeEmail(input: string): string | null {
  const email = input.trim().toLowerCase();
  if (email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email)) return null;
  return email;
}

/** Problems with a display name. An empty list means it is valid. */
export function checkDisplayName(input: string): string[] {
  const name = input.trim();
  if (name.length < MIN_NAME_LENGTH || name.length > MAX_NAME_LENGTH)
    return [`a display name has ${MIN_NAME_LENGTH} to ${MAX_NAME_LENGTH} characters`];
  // Control characters and invisible format characters can disguise one name as another.
  if (/[\p{Cc}\p{Cf}]/u.test(name)) return ['a display name cannot contain invisible characters'];
  return [];
}

export type TokenState = 'valid' | 'expired' | 'used';

/** Whether a sign-in token still works at `now`. */
export function tokenState(
  token: { expiresAt: string; usedAt: string | null },
  now: Date,
): TokenState {
  if (token.usedAt !== null) return 'used';
  return Date.parse(token.expiresAt) > now.getTime() ? 'valid' : 'expired';
}

/** True if a new sign-in link may be sent, given how many were sent in the last hour. */
export function maySendSignInLink(sentInLastHour: number): boolean {
  return sentInLastHour < SIGN_IN_LINKS_PER_HOUR;
}

export function expiresAt(now: Date, ttlMs: number): string {
  return new Date(now.getTime() + ttlMs).toISOString();
}

/**
 * The path to return to after sign-in. Only a path on this site is allowed, so a crafted
 * link cannot send someone to another site after they sign in.
 */
export function safeNextPath(value: string | null | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return '/';
  if (/[\\\p{Cc}]/u.test(value)) return '/';
  return value;
}
