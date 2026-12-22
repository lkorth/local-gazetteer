import type { HtmlStore, StoredHtml } from '@local-gazetteer/core';

/** Stores rendered HTML in R2, with its ETag and cache tags in custom metadata. */
export class R2HtmlStore implements HtmlStore {
  constructor(private readonly bucket: R2Bucket) {}

  async put(key: string, value: StoredHtml): Promise<void> {
    await this.bucket.put(key, value.html, {
      httpMetadata: { contentType: 'text/html; charset=utf-8' },
      customMetadata: {
        etag: value.etag,
        cacheTags: value.cacheTags.join(','),
        ...(value.redirect === undefined ? {} : { redirect: value.redirect }),
      },
    });
  }

  async delete(key: string): Promise<void> {
    await this.bucket.delete(key);
  }

  async list(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix, cursor });
      keys.push(...page.objects.map((o) => o.key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return keys;
  }

  async get(key: string): Promise<StoredHtml | null> {
    const object = await this.bucket.get(key);
    if (!object) return null;
    const redirect = object.customMetadata?.redirect;
    return {
      ...(redirect === undefined ? {} : { redirect }),
      html: await object.text(),
      etag: object.customMetadata?.etag ?? object.etag,
      cacheTags: (object.customMetadata?.cacheTags ?? '').split(',').filter(Boolean),
    };
  }
}
