import type { GazetteerConfig } from '@local-gazetteer/core';
import { BASEMAP_PREFIX } from '@local-gazetteer/core';
import type { Hono } from 'hono';
import type { AppEnv } from './session.js';

/** The largest part of the file that one request can ask for. The map asks for far less. */
const MAX_PART_BYTES = 16 * 1024 * 1024;

/**
 * Serves the tiles of the map: one PMTiles file in R2, which the browser reads in parts
 * (decision 0013). Only the file that the configuration names has a route.
 *
 * A request must ask for a range. The whole file can be large, and nothing on the site needs it.
 */
export function registerBasemapRoute(app: Hono<AppEnv>, config: GazetteerConfig): void {
  const file = config.map.basemap?.file;
  if (file === undefined) return;
  const key = `${BASEMAP_PREFIX}${file}`;

  app.get(`/${key}`, async (c) => {
    const range = parseRange(c.req.header('range'));
    if (!range) return c.text('Ask for a part of this file, with a Range header.', 416, NO_STORE);
    const object = await getPart(c.env.CONTENT, key, range);
    if (object === 'missing') return c.text('This file is not here.', 404, NO_STORE);
    if (object === 'outside') return c.text('The file is shorter than that.', 416, NO_STORE);
    const length = Math.min(range.length, object.size - range.offset);
    return new Response(object.body, {
      status: 206,
      headers: {
        'content-type': 'application/vnd.pmtiles',
        'content-length': String(length),
        'content-range': `bytes ${range.offset}-${range.offset + length - 1}/${object.size}`,
        'accept-ranges': 'bytes',
        etag: object.httpEtag,
        // The name of the file changes with its content.
        'cache-control': 'public, max-age=31536000, immutable',
      },
    });
  });
}

const NO_STORE = { 'cache-control': 'no-store' };

interface Range {
  offset: number;
  length: number;
}

/** One range with a start and an end, which is all that a PMTiles reader sends. */
export function parseRange(header: string | undefined): Range | null {
  const match = /^bytes=(\d{1,15})-(\d{1,15})$/.exec(header ?? '');
  if (!match) return null;
  const offset = Number(match[1]);
  const length = Number(match[2]) - offset + 1;
  return length > 0 && length <= MAX_PART_BYTES ? { offset, length } : null;
}

async function getPart(
  bucket: R2Bucket,
  key: string,
  range: Range,
): Promise<R2ObjectBody | 'missing' | 'outside'> {
  try {
    return (await bucket.get(key, { range })) ?? 'missing';
  } catch (error) {
    // R2 throws for a range that starts after the end. Any other failure is a real one.
    const head = await bucket.head(key);
    if (head && range.offset >= head.size) return 'outside';
    throw error;
  }
}
