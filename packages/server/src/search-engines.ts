import type { GazetteerConfig, IpRange, SearchEngine } from '@local-gazetteer/core';
import {
  SEARCH_ENGINES,
  claimedSearchEngines,
  crawlerRanges,
  isInRanges,
  parseIpRange,
  robotsTxt,
} from '@local-gazetteer/core';
import type { Hono, MiddlewareHandler } from 'hono';
import type { Env } from './env.js';
import type { AppCtx, AppEnv } from './session.js';

const PREFIX = 'search-engines/';
const HOUR_MS = 60 * 60 * 1000;

/** The scheduled job runs once an hour. A little less than a day, so that it never skips one. */
const REFRESH_AFTER_MS = 23 * HOUR_MS;

/**
 * A list that is older can lack new addresses of the crawler. An address on it still counts, but
 * one that isn't on it can belong to the crawler after all.
 */
const OLD_AFTER_MS = 14 * 24 * HOUR_MS;

/** How long an isolate uses a list before it looks in R2 again, and how long without a list. */
const KEEP_MS = 10 * 60 * 1000;
const RETRY_MS = 60 * 1000;

const FETCH_TIMEOUT_MS = 10_000;
/** The largest file has a few dozen kilobytes. */
const MAX_FILE_BYTES = 2_000_000;

/** The addresses of one crawler, as they lie in R2. */
interface StoredRanges {
  fetchedAt: string;
  prefixes: string[];
}

interface KnownRanges {
  ranges: readonly IpRange[];
  /** Milliseconds, like the one below. */
  fetchedAt: number;
}

type Loaded = { until: number; known: Promise<KnownRanges | null> };
const loaded = new WeakMap<R2Bucket, Map<SearchEngine, Loaded>>();

/**
 * Whether a request comes from a search engine that the site named. `unknown` means that it says
 * so, and that the site can't tell, because it has no list of addresses or an old one.
 *
 * The user agent only decides which list to look at. The address stays in memory: nothing here
 * stores it, logs it or sends it to anyone.
 */
export async function namedSearchEngine(
  c: AppCtx,
  config: GazetteerConfig,
  now: Date,
): Promise<'yes' | 'no' | 'unknown'> {
  const named = config.geoGate?.searchEngines ?? [];
  let answer: 'no' | 'unknown' = 'no';
  for (const engine of claimedSearchEngines(c.req.header('user-agent') ?? '')) {
    if (!named.includes(engine)) continue;
    const known = await rangesOf(c, engine, now.getTime());
    if (known && isInRanges(c.req.header('cf-connecting-ip') ?? '', known.ranges)) return 'yes';
    if (!known || now.getTime() - known.fetchedAt > OLD_AFTER_MS) answer = 'unknown';
  }
  return answer;
}

function rangesOf(c: AppCtx, engine: SearchEngine, now: number) {
  const bucket = c.env.CONTENT;
  const lists = loaded.get(bucket) ?? new Map<SearchEngine, Loaded>();
  loaded.set(bucket, lists);
  const kept = lists.get(engine);
  if (kept && now < kept.until) return kept.known;
  const entry: Loaded = { until: now + KEEP_MS, known: Promise.resolve(null) };
  entry.known = readRanges(bucket, engine).then((stored) => {
    if (stored)
      return {
        ranges: stored.prefixes.map(parseIpRange).filter((range) => range !== null),
        fetchedAt: Date.parse(stored.fetchedAt),
      };
    entry.until = now + RETRY_MS;
    console.warn(
      `The site has no addresses of ${engine}, so its crawler can't read from outside. The scheduled job fetches them.`,
    );
    return null;
  });
  lists.set(engine, entry);
  // Other requests wait for this one, so it has to finish even if its own client goes away.
  c.executionCtx.waitUntil(entry.known);
  return entry.known;
}

/**
 * Null if there is no list or a broken one, or if R2 fails, which is no reason to answer a crawler
 * with an error page. The scheduled job then fetches the list again.
 */
async function readRanges(bucket: R2Bucket, engine: SearchEngine): Promise<StoredRanges | null> {
  try {
    const object = await bucket.get(keyOf(engine));
    if (!object) return null;
    const stored = await object.json();
    if (!isStoredRanges(stored)) throw new Error('The file has another form');
    return stored;
  } catch (error) {
    console.error(`reading the addresses of ${engine} failed`, error);
    return null;
  }
}

function isStoredRanges(value: unknown): value is StoredRanges {
  const { fetchedAt, prefixes } = (value ?? {}) as Partial<Record<keyof StoredRanges, unknown>>;
  return (
    typeof fetchedAt === 'string' &&
    !Number.isNaN(Date.parse(fetchedAt)) &&
    Array.isArray(prefixes) &&
    prefixes.every((prefix) => typeof prefix === 'string')
  );
}

const keyOf = (engine: SearchEngine) => `${PREFIX}${engine}.json`;

/**
 * Fetches the addresses of the named search engines once a day, for the scheduled job. After a
 * failure, the last good list stays. Without a limit on reading, nothing needs them.
 */
export async function refreshSearchEngines(
  env: Pick<Env, 'CONTENT' | 'ASSETS'>,
  config: GazetteerConfig,
  now: Date,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
): Promise<void> {
  const engines = config.geoGate?.searchEngines;
  if (!engines) return;
  await warnAboutStaticRobots(env);
  if (!config.geoGate?.read) return;
  for (const engine of new Set(engines)) {
    const stored = await readRanges(env.CONTENT, engine);
    const age = stored ? now.getTime() - Date.parse(stored.fetchedAt) : Infinity;
    if (age < REFRESH_AFTER_MS) continue;
    try {
      const prefixes = await fetchRanges(engine, fetcher);
      const fresh: StoredRanges = { fetchedAt: now.toISOString(), prefixes };
      await env.CONTENT.put(keyOf(engine), JSON.stringify(fresh), {
        httpMetadata: { contentType: 'application/json' },
      });
    } catch (error) {
      const state = !stored
        ? 'there is none yet'
        : `the one from ${stored.fetchedAt} stays${age > OLD_AFTER_MS ? ', which is too old to refuse anyone' : ''}`;
      console.error(`fetching the addresses of ${engine} failed, and ${state}`, error);
    }
  }
}

async function fetchRanges(engine: SearchEngine, fetcher: typeof fetch): Promise<string[]> {
  const response = await fetcher(SEARCH_ENGINES[engine].ranges, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  // The engines move their lists, so a redirect is fine, but not one that gives up encryption.
  const problem = !response.ok
    ? `HTTP ${response.status}`
    : !response.url.startsWith('https:')
      ? 'The answer came without encryption'
      : Number(response.headers.get('content-length')) > MAX_FILE_BYTES &&
        'The answer is too large';
  if (problem) {
    await response.body?.cancel();
    throw new Error(problem);
  }
  const text = await response.text();
  const prefixes = text.length <= MAX_FILE_BYTES ? crawlerRanges(JSON.parse(text)) : null;
  if (!prefixes) throw new Error('The answer is not a list of addresses');
  return prefixes;
}

/** A static file answers before the Worker, so the rules of the configuration would not count. */
async function warnAboutStaticRobots({ ASSETS }: Pick<Env, 'ASSETS'>): Promise<void> {
  try {
    const response = await ASSETS?.fetch('https://assets.invalid/robots.txt');
    await response?.body?.cancel();
    if (response?.ok)
      console.warn(
        'public/robots.txt hides the rules from geoGate.searchEngines. Delete the file and deploy again.',
      );
  } catch (error) {
    console.error('looking for a static robots.txt failed', error);
  }
}

/** `/robots.txt` from the configuration, for a site that names its search engines. */
export function registerRobotsRoute(app: Hono<AppEnv>, config: GazetteerConfig): void {
  const engines = config.geoGate?.searchEngines;
  if (!engines) return;
  const text = robotsTxt(engines, config.site.origin);
  app.get('/robots.txt', (c) => c.text(text, 200, { 'cache-control': 'public, max-age=3600' }));
}

/**
 * Tells every crawler that isn't named to leave the site out of its index. Most never see this,
 * because robots.txt keeps them away. It is for those that ignore robots.txt or read it late. The
 * header gives no access to anyone, so the user agent is enough to decide about it.
 */
export function askOthersNotToIndex(config: GazetteerConfig): MiddlewareHandler<AppEnv> {
  const engines = config.geoGate?.searchEngines;
  return async (c, next) => {
    await next();
    if (!engines) return;
    c.header('vary', 'User-Agent', { append: true });
    const claimed = claimedSearchEngines(c.req.header('user-agent') ?? '');
    if (!claimed.some((engine) => engines.includes(engine))) c.header('x-robots-tag', 'noindex');
  };
}
