/**
 * Rules for accounts, sign-in links and sessions. The server stores the records and sends
 * the email. These rules decide what is valid.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long a session lasts after its last use. */
export const SESSION_IDLE_MS = 30 * DAY_MS;
/** How long a session lasts after the sign-in at most, whatever its use. */
export const SESSION_MAX_MS = 365 * DAY_MS;
/** A use renews a session only if the last renewal is at least this long ago. */
export const SESSION_RENEWAL_MS = DAY_MS;
/** How long a sign-in link works. It also works only once. */
export const SIGN_IN_TOKEN_TTL_MS = 15 * 60 * 1000;

const MAX_EMAIL_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:".]+$/;
const MIN_NAME_LENGTH = 2;
const MAX_NAME_LENGTH = 40;

/** The address in a standard form, or null if it is not a plausible email address. */
export function normalizeEmail(input: string): string | null {
  const email = input.trim().toLowerCase();
  if (email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email)) return null;
  // A pasted address can hold characters that nobody sees, and would then match no other.
  if (/[\p{Cc}\p{Cf}]/u.test(email)) return null;
  return email;
}

/** Problems with a display name. An empty list means it is valid. */
export function checkDisplayName(input: string): string[] {
  const name = input.trim();
  if (name.length < MIN_NAME_LENGTH || name.length > MAX_NAME_LENGTH)
    return [`A display name must be ${MIN_NAME_LENGTH} to ${MAX_NAME_LENGTH} characters.`];
  // Control characters and invisible format characters can disguise one name as another.
  if (/[\p{Cc}\p{Cf}]/u.test(name)) return ['A display name can’t contain invisible characters.'];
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

export function expiresAt(now: Date, ttlMs: number): string {
  return new Date(now.getTime() + ttlMs).toISOString();
}

/** When a session from a sign-in at `createdAt` ends, if nobody uses it after `now`. */
export function sessionEnd(createdAt: Date, now: Date): string {
  return new Date(
    Math.min(now.getTime() + SESSION_IDLE_MS, createdAt.getTime() + SESSION_MAX_MS),
  ).toISOString();
}

/**
 * The new end of a session that is used at `now`, or null if it keeps the one it has: it was
 * renewed less than a day ago, it lasts until its limit already, or it has ended.
 */
export function renewedSessionEnd(
  session: { createdAt: string; expiresAt: string },
  now: Date,
): string | null {
  const left = Date.parse(session.expiresAt) - now.getTime();
  // The end tells when the last renewal was, except at the limit, where no later end exists.
  if (left <= 0 || left > SESSION_IDLE_MS - SESSION_RENEWAL_MS) return null;
  const end = sessionEnd(new Date(session.createdAt), now);
  return Date.parse(end) > Date.parse(session.expiresAt) ? end : null;
}

/** The pages of the sign-in itself, with everything below them. */
const SIGN_IN_PATHS = ['/login', '/logout', '/account/passkey-offer'];

/**
 * The path to return to after sign-in. Only a path on this site is allowed, so a crafted
 * link cannot send someone to another site after they sign in. A page of the sign-in itself is
 * no place to return to: its address would hold another `next`, or only take a form.
 */
export function safeNextPath(value: string | null | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return '/';
  if (/[\\\p{Cc}]/u.test(value)) return '/';
  // As a browser reads it: without the query and the hash, and with `..` resolved.
  const { pathname } = new URL(value, 'https://site.invalid');
  if (SIGN_IN_PATHS.some((path) => `${pathname}/`.startsWith(`${path}/`))) return '/';
  return value;
}
