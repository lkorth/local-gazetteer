import type { RateLimitRule } from '@local-gazetteer/core';
import { editLimit, periodEnd, secondsUntil, waitInWords } from '@local-gazetteer/core';
import type { Account } from './accounts.js';
import { clientKey } from './client-key.js';
import type { RevisionResult } from './publish.js';
import type { AppCtx } from './session.js';

/**
 * Rows of earlier periods that one request deletes. Each request adds one row at most, so the
 * table shrinks, and no request has to delete everything that a flood left behind.
 */
const CLEANUP_ROWS = 100;

export type Slot =
  { allowed: true; key: string; expiresAt: string } | { allowed: false; retryAfter: number };

/**
 * Counts requests in D1, for limits with a period longer than Cloudflare's rate limiting
 * binding supports. The count is exact, because D1 runs one write at a time. Periods follow
 * the clock, so a client that waits for the end of one can make up to twice the number of
 * requests in a short time.
 */
export class D1RateLimiter {
  constructor(private readonly db: D1Database) {}

  /** Takes one of the slots of the current period, or says when the next period starts. */
  async take(key: string, rule: RateLimitRule, now: Date): Promise<Slot> {
    const end = periodEnd(rule, now);
    const expiresAt = end.toISOString();
    const [, counted] = await this.db.batch([
      this.db
        .prepare(
          `DELETE FROM rate_limits WHERE (key, expires_at) IN
           (SELECT key, expires_at FROM rate_limits WHERE expires_at <= ? LIMIT ?)`,
        )
        .bind(now.toISOString(), CLEANUP_ROWS),
      // Returns no row when the count is at the limit.
      this.db
        .prepare(
          `INSERT INTO rate_limits (key, expires_at, count) VALUES (?1, ?2, 1)
           ON CONFLICT (key, expires_at) DO UPDATE SET count = count + 1 WHERE count < ?3
           RETURNING count`,
        )
        .bind(key, expiresAt, rule.requests),
    ]);
    return counted?.results.length
      ? { allowed: true, key, expiresAt }
      : { allowed: false, retryAfter: secondsUntil(end, now) };
  }

  /**
   * Gives a slot back, for a request that turned out to do nothing. If that fails, the request
   * still counts, and nothing else goes wrong.
   */
  async release(slot: Extract<Slot, { allowed: true }>): Promise<void> {
    try {
      await this.db
        .prepare(
          'UPDATE rate_limits SET count = count - 1 WHERE key = ? AND expires_at = ? AND count > 0',
        )
        .bind(slot.key, slot.expiresAt)
        .run();
    } catch (error) {
      console.error('giving back a rate limit slot failed', error);
    }
  }
}

let warnedAboutBinding = false;

/**
 * Whether this client may search now. Cloudflare counts in the memory of each of its locations,
 * so the count is approximate and costs no database write.
 *
 * Search answers when the limiter fails or the instance has no binding for it: a search costs
 * little, and readers need it more than the site needs the limit.
 */
export async function maySearch(c: AppCtx): Promise<boolean> {
  const limiter = c.env.SEARCH_LIMITER;
  if (!limiter) {
    if (!warnedAboutBinding)
      console.warn('SEARCH_LIMITER is not configured, so searches have no rate limit');
    warnedAboutBinding = true;
    return true;
  }
  try {
    const key = await clientKey(c, 'search', new Date());
    return (await limiter.limit({ key })).success;
  } catch (error) {
    console.error('the search rate limit failed, so the search goes on', error);
    return true;
  }
}

/** An edit that was not submitted, because its author is at the limit. */
export interface EditLimited {
  ok: false;
  errors: string[];
  conflict?: undefined;
  /** Seconds until the author can submit again. */
  retryAfter: number;
}

/**
 * Submits an edit if its author is below the limit. It counts the edits that were stored, also
 * the ones that wait for review. A refused edit, such as a conflict, gives its slot back.
 *
 * The slot is taken before the edit is stored, so edits at the same moment cannot pass the
 * limit together. Counting the author's rows in `revisions` could not prevent that. `submit`
 * does all the reading that only the publish needs, so a refused edit costs almost nothing.
 *
 * If the limiter fails, the edit goes on: losing an author's work is worse than one edit too
 * many, and the edits of new accounts wait for review anyway.
 */
export async function submitWithinLimit(
  db: D1Database,
  account: Account,
  submit: () => Promise<RevisionResult>,
): Promise<RevisionResult | EditLimited> {
  const limiter = new D1RateLimiter(db);
  const rule = editLimit(account.trustLevel);
  let slot: Slot | null = null;
  try {
    slot = await limiter.take(`edit:${account.id}`, rule, new Date());
  } catch (error) {
    console.error('the edit rate limit failed, so the edit goes on', error);
  }
  if (slot?.allowed === false)
    return {
      ok: false,
      errors: [
        `Your account can make ${rule.requests} edits an hour, and you made that many. Try again in ${waitInWords(slot.retryAfter)}.`,
      ],
      retryAfter: slot.retryAfter,
    };
  // An error can come after the edit was stored, so then the slot stays taken.
  const result = await submit();
  if (!result.ok && slot) await limiter.release(slot);
  return result;
}
