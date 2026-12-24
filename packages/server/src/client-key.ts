import { clientNetwork } from '@local-gazetteer/core';
import { randomBytes, toHex } from './accounts.js';
import type { AppCtx } from './session.js';

const SECRET_PREFIX = 'rate-limit/';
const DAY_MS = 24 * 60 * 60 * 1000;

/** How often one request tries to store a new secret. */
const WRITES = 2;

/**
 * The waits between the looks for the secret after R2 refused a write, in ms. Together they are
 * longer than the second in which R2 refuses another write to the same key.
 */
const LOOKS_MS = [100, 300, 700];

/** The latest secret that this isolate read, per bucket. Requests at the same moment share it. */
const secrets = new WeakMap<R2Bucket, { day: string; key: Promise<CryptoKey> }>();

/**
 * A key that stands for the client of a request in a rate limit. It is an HMAC of the client's
 * network and the purpose, so nobody can turn it back into an address without the secret, and
 * the keys of two limits cannot be matched with each other. The secret changes each day.
 *
 * The address comes from `CF-Connecting-IP`, which Cloudflare sets on every request that
 * reaches a Worker from the internet, whatever the client sent. No other header counts.
 * Requests with no address, or with one that makes no sense, all share one key: they never
 * escape the limit, and in production there are none.
 */
export async function clientKey(c: AppCtx, purpose: string, now: Date): Promise<string> {
  const network = clientNetwork(c.req.header('cf-connecting-ip') ?? '') ?? 'unknown';
  const mac = await crypto.subtle.sign(
    'HMAC',
    await secretOfDay(c, now),
    new TextEncoder().encode(`${purpose}\n${network}`),
  );
  return `${purpose}:${toHex(mac)}`;
}

/**
 * The secret of the UTC day. The first request of the day that needs it makes it. It is in R2
 * and not in D1, because D1 holds the hashes: someone who reads the database, or an old copy
 * of it, does not get the secret as well.
 */
async function secretOfDay(c: AppCtx, now: Date): Promise<CryptoKey> {
  const bucket = c.env.CONTENT;
  const day = now.toISOString().slice(0, 10);
  const known = secrets.get(bucket);
  if (known?.day === day) return known.key;

  const entry = { day, key: loadSecret(c, day) };
  secrets.set(bucket, entry);
  // Other requests wait for this one, so it has to finish even if its own client goes away.
  c.executionCtx.waitUntil(entry.key.catch(() => undefined));
  try {
    return await entry.key;
  } catch (error) {
    // The next request tries again.
    if (secrets.get(bucket) === entry) secrets.delete(bucket);
    throw error;
  }
}

/**
 * Reads the secret of the day, or stores a new one. All isolates have to agree on one, so a
 * write succeeds only if there is none yet. An isolate that comes second uses the stored one.
 */
async function loadSecret(c: AppCtx, day: string): Promise<CryptoKey> {
  const bucket = c.env.CONTENT;
  const name = SECRET_PREFIX + day;
  let refusal: unknown;
  let stored = await bucket.get(name);
  for (let write = 0; !stored && write < WRITES; write++) {
    const bytes = randomBytes();
    let waits = [0];
    try {
      const mine = await bucket.put(name, bytes, {
        onlyIf: new Headers({ 'if-none-match': '*' }),
      });
      if (mine) {
        c.executionCtx.waitUntil(deleteOldSecrets(bucket, day));
        return importSecret(bytes);
      }
    } catch (error) {
      // R2 refuses a second write to one key within a second. Another isolate is then storing
      // the secret right now, so look for it before the next write, and also after the last.
      refusal = error;
      waits = LOOKS_MS;
    }
    for (const wait of waits) {
      if (wait) await scheduler.wait(wait);
      stored = await bucket.get(name);
      if (stored) break;
    }
  }
  if (!stored) throw new Error('the rate limit secret could not be stored', { cause: refusal });
  return importSecret(await stored.arrayBuffer());
}

function importSecret(bytes: BufferSource): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

/**
 * Deletes the secrets from before yesterday. Yesterday's stays for requests that began before
 * midnight and for isolates whose clock is a little behind. A failure only leaves an old
 * secret for the next day's cleanup, so it stops nothing.
 */
async function deleteOldSecrets(bucket: R2Bucket, day: string): Promise<void> {
  try {
    const yesterday = new Date(Date.parse(day) - DAY_MS).toISOString().slice(0, 10);
    const { objects } = await bucket.list({ prefix: SECRET_PREFIX });
    const old = objects.map((o) => o.key).filter((key) => key < SECRET_PREFIX + yesterday);
    if (old.length) await bucket.delete(old);
  } catch (error) {
    console.error('deleting old rate limit secrets failed', error);
  }
}
