import { SIGN_IN_TOKEN_TTL_MS } from './auth.js';
import type { TrustLevel } from './page.js';

/** At most `requests` in each period of `periodSeconds`. */
export interface RateLimitRule {
  requests: number;
  periodSeconds: number;
}

const HOUR_SECONDS = 60 * 60;
const DAY_SECONDS = 24 * HOUR_SECONDS;

/**
 * Every rate limit of the engine (decision 0017). Change them here.
 *
 * `search` is the one limit that Cloudflare counts. Its numbers are also in the `ratelimits`
 * section of each instance's wrangler configuration, and the two must agree.
 */
export const RATE_LIMITS = {
  /** Search pages and suggestions together, per client. A library shares one address. */
  search: { requests: 120, periodSeconds: 60 },
  /** Sign-in emails that one client can ask for. */
  signInPerClient: { requests: 10, periodSeconds: HOUR_SECONDS },
  /**
   * Sign-in emails to one address, whoever asks for them. The period is the lifetime of a link,
   * so while an address is at its limit, the links it was sent have not expired.
   */
  signInPerEmail: { requests: 5, periodSeconds: SIGN_IN_TOKEN_TTL_MS / 1000 },
  /** Tries to sign in with a passkey, per client. They send no email, so more fit than above. */
  passkeyPerClient: { requests: 60, periodSeconds: HOUR_SECONDS },
  /**
   * Tries to add a passkey, per account. Each passkey that is added or removed sends an email, and
   * only an added one can be removed, so this also limits the emails.
   */
  passkeyPerAccount: { requests: 20, periodSeconds: HOUR_SECONDS },
  /** Submitted edits of an account with the `new` trust level. */
  editNew: { requests: 10, periodSeconds: HOUR_SECONDS },
  /** Submitted edits of every other account. */
  editTrusted: { requests: 60, periodSeconds: HOUR_SECONDS },
  /**
   * New display names, per account. Old edits show the new name too, so someone who keeps changing
   * it is hard to follow. The day is one of UTC.
   */
  nameChange: { requests: 5, periodSeconds: DAY_SECONDS },
  /**
   * Uploaded photos of an account with the `new` trust level. Each one costs the site a few
   * transformations, and someone has to look at it. The day is one of UTC.
   */
  photoNew: { requests: 10, periodSeconds: DAY_SECONDS },
  /** Uploaded photos of every other account. */
  photoTrusted: { requests: 50, periodSeconds: DAY_SECONDS },
  /** Questions of an account with the `new` trust level. Each one waits for someone to review it. */
  questionNew: { requests: 10, periodSeconds: DAY_SECONDS },
  /** Questions of every other account. */
  questionTrusted: { requests: 50, periodSeconds: DAY_SECONDS },
  /** Answers in plain words of an account with the `new` trust level. Each one waits for review. */
  answerNew: { requests: 10, periodSeconds: DAY_SECONDS },
  /** Answers in plain words of every other account. */
  answerTrusted: { requests: 50, periodSeconds: DAY_SECONDS },
  /**
   * Emails to people whom an admin adds, per admin. Adding someone sends one, and so does another
   * try after a failure. The day is one of UTC.
   */
  accountAdd: { requests: 20, periodSeconds: DAY_SECONDS },
  /** Reports from one client without an account. The secret of its key changes with the day of UTC too. */
  reportPerClient: { requests: 5, periodSeconds: DAY_SECONDS },
  /**
   * Reports from everyone without an account together. Someone with many addresses gets past the limit
   * per client, and this one keeps the worst day down to what a moderator can read in a few minutes.
   */
  reportWithoutAccount: { requests: 30, periodSeconds: DAY_SECONDS },
  /**
   * Reports of an account with the `new` trust level. Reports with an account don't count for the two
   * above, so signing in helps once those are full.
   */
  reportNew: { requests: 5, periodSeconds: DAY_SECONDS },
  /** Reports of every other account. */
  reportTrusted: { requests: 20, periodSeconds: DAY_SECONDS },
} as const satisfies Record<string, RateLimitRule>;

export function editLimit(trustLevel: TrustLevel): RateLimitRule {
  return trustLevel === 'new' ? RATE_LIMITS.editNew : RATE_LIMITS.editTrusted;
}

export function photoLimit(trustLevel: TrustLevel): RateLimitRule {
  return trustLevel === 'new' ? RATE_LIMITS.photoNew : RATE_LIMITS.photoTrusted;
}

export function questionLimit(trustLevel: TrustLevel): RateLimitRule {
  return trustLevel === 'new' ? RATE_LIMITS.questionNew : RATE_LIMITS.questionTrusted;
}

export function answerLimit(trustLevel: TrustLevel): RateLimitRule {
  return trustLevel === 'new' ? RATE_LIMITS.answerNew : RATE_LIMITS.answerTrusted;
}

export function reportLimit(trustLevel: TrustLevel): RateLimitRule {
  return trustLevel === 'new' ? RATE_LIMITS.reportNew : RATE_LIMITS.reportTrusted;
}

/**
 * The end of the period that `now` is in. Periods follow the clock, so an hour limit starts
 * again at each full hour for everyone.
 */
export function periodEnd(rule: RateLimitRule, now: Date): Date {
  const ms = rule.periodSeconds * 1000;
  return new Date((Math.floor(now.getTime() / ms) + 1) * ms);
}

/** Whole seconds from `now` until `then`, at least one. The value of a `Retry-After` header. */
export function secondsUntil(then: Date, now: Date): number {
  return Math.max(1, Math.ceil((then.getTime() - now.getTime()) / 1000));
}

/** "23 minutes" or "5 hours", for a message that says when to try again. */
export function waitInWords(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  if (minutes > 60) return `${Math.ceil(minutes / 60)} hours`;
  return minutes <= 1 ? '1 minute' : `${minutes} minutes`;
}
