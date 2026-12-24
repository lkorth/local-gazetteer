import type { HtmlStore, StoredHtml, StoredKey } from '@local-gazetteer/core';

const HTML_TYPE = 'text/html; charset=utf-8';

/**
 * Waits before R2 gets a refused write again, in milliseconds. R2 takes one write per second
 * to a key and refuses the others, so a shorter wait would only meet the same limit.
 */
const RETRY_WAITS = [1100, 2200];

/** How often a write starts again because another one came between, before it gives up. */
const MAX_OVERTAKEN = 10;

/**
 * After this many writes in a row that gave up, storage counts as down, and the other writes
 * of the request fail at once. A request with many pages would otherwise wait for each.
 */
const DOWN_AFTER = 6;

/** A write that R2 never got, because storage counts as down. */
export class StorageDownError extends Error {
  constructor(key: string) {
    super(`${key} was not written, because storage failed too often`);
    this.name = 'StorageDownError';
  }
}

/**
 * Rendered HTML in R2, with its ETag, its cache tags and its version in custom metadata.
 *
 * A write reads the version of the stored copy, and then replaces exactly that copy, or
 * creates the object if there was none. R2 compares and writes in one step (`onlyIf`). If
 * another write came between, this one starts again at once from the new copy. If R2 fails,
 * it waits first.
 *
 * R2 compares ETags, and its ETag is a hash of the body alone. The body therefore ends with
 * the version. Without it, a page that changed back to an earlier text has the earlier ETag,
 * and a write that waited since then replaces the newer copy.
 */
export class R2HtmlStore implements HtmlStore {
  /** Writes in a row that gave up. */
  private failures = 0;

  constructor(
    private readonly bucket: R2Bucket,
    private readonly wait: (ms: number) => Promise<unknown> = sleep,
  ) {}

  put(key: string, value: StoredHtml): Promise<number> {
    return this.write(key, value.version, value.html, value.contentType ?? HTML_TYPE, {
      etag: value.etag,
      cacheTags: value.cacheTags.join(','),
      ...(value.redirect === undefined ? {} : { redirect: value.redirect }),
    });
  }

  /** R2 cannot delete on a condition, so a removed page is an object with no text. */
  remove(key: string, version: number): Promise<number> {
    return this.write(key, version, '', HTML_TYPE, { removed: 'true' });
  }

  private async write(...args: Parameters<R2HtmlStore['tryWrite']>): Promise<number> {
    if (this.failures >= DOWN_AFTER) throw new StorageDownError(args[0]);
    try {
      const version = await this.tryWrite(...args);
      this.failures = 0;
      return version;
    } catch (error) {
      this.failures++;
      throw error;
    }
  }

  private async tryWrite(
    key: string,
    version: number,
    text: string,
    contentType: string,
    metadata: Record<string, string>,
  ): Promise<number> {
    const body = `${text}${versionLine(version)}`;
    const customMetadata = { ...metadata, version: String(version) };
    let refused = 0;
    let overtaken = 0;
    while (overtaken < MAX_OVERTAKEN) {
      try {
        const stored = await this.bucket.head(key);
        if (stored && versionOf(stored) > version) return versionOf(stored);
        const written = await this.bucket.put(key, body, {
          httpMetadata: { contentType },
          customMetadata,
          onlyIf: stored ? { etagMatches: stored.etag } : new Headers({ 'if-none-match': '*' }),
        });
        if (written) return version;
        overtaken++;
      } catch (error) {
        const wait = RETRY_WAITS[refused++];
        if (wait === undefined) throw error;
        // Not the same wait for everyone, or two writers meet again.
        await this.wait(wait * (1 + Math.random() / 2));
      }
    }
    throw new Error(`Other writes to ${key} kept coming between`);
  }

  async list(prefix: string): Promise<StoredKey[]> {
    const keys: StoredKey[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix, cursor, include: ['customMetadata'] });
      keys.push(
        ...page.objects.map((o) => ({ key: o.key, version: versionOf(o), removed: isRemoved(o) })),
      );
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return keys;
  }

  async get(key: string): Promise<StoredHtml | null> {
    const object = await this.bucket.get(key);
    if (!object) return null;
    const body = await object.text();
    if (isRemoved(object)) return null;
    const version = versionOf(object);
    const line = versionLine(version);
    const redirect = object.customMetadata?.redirect;
    return {
      ...(redirect === undefined ? {} : { redirect }),
      html: body.endsWith(line) ? body.slice(0, -line.length) : body,
      contentType: object.httpMetadata?.contentType ?? HTML_TYPE,
      etag: etagOf(object),
      cacheTags: (object.customMetadata?.cacheTags ?? '').split(',').filter(Boolean),
      version,
    };
  }

  async isCurrent(key: string, copy: StoredHtml): Promise<boolean> {
    const stored = await this.bucket.head(key);
    return (
      stored !== null &&
      !isRemoved(stored) &&
      versionOf(stored) === copy.version &&
      stored.customMetadata?.redirect === copy.redirect &&
      etagOf(stored) === copy.etag
    );
  }
}

/** The last line of every stored body. `get` takes it off. */
function versionLine(version: number): string {
  return `\n<!-- version ${version} -->`;
}

/** A page from before versions existed counts as the oldest. */
function versionOf(object: R2Object): number {
  return Number(object.customMetadata?.version ?? 0);
}

function etagOf(object: R2Object): string {
  return object.customMetadata?.etag ?? object.etag;
}

function isRemoved(object: R2Object): boolean {
  return object.customMetadata?.removed === 'true';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
