import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { rebuildAll, submitRevision } from '../src/index.js';
import { contentSecurityPolicy } from '../src/security-headers.js';
import { makeDeps, ORIGIN, revision, source } from './helpers.js';
import worker from './worker.js';

/**
 * Calls the Worker and waits for its background work (cache writes), so no write is still
 * running when the next test resets storage. It also reads the whole body, because workerd
 * keeps an unread body stream open, and the next test's storage reset then logs an error.
 */
async function call(request: Request, bindings: typeof env = env): Promise<Response> {
  const ctx = createExecutionContext();
  const fetchHandler = worker.fetch as (
    r: Request,
    e: typeof env,
    c: ExecutionContext,
  ) => Promise<Response>;
  const response = await fetchHandler(request, bindings, ctx);
  const body = await response.arrayBuffer();
  await waitOnExecutionContext(ctx);
  return new Response(NULL_BODY_STATUSES.has(response.status) ? null : body, response);
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/** True if the edge cache holds the page. Releases the cached body for the same reason. */
async function isCached(path: string): Promise<boolean> {
  const hit = await caches.default.match(new Request(`${ORIGIN}${path}`));
  await hit?.body?.cancel();
  return hit !== undefined;
}

const get = (path: string, init?: RequestInit, origin = ORIGIN) =>
  call(new Request(`${origin}${path}`, init));

function expectSecurityHeaders(response: Response): void {
  expect(response.headers.get('content-security-policy')).toBe(contentSecurityPolicy(ORIGIN));
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(response.headers.get('x-frame-options')).toBe('DENY');
}

const page = source({ title: 'Elm Park', type: 'place', place_type: 'park' }, 'Green & quiet.');

beforeEach(async () => {
  await caches.default.delete(new Request(`${ORIGIN}/elm-park`));
});

describe('reading pages', () => {
  it('serves rendered HTML with revalidation and security headers', async () => {
    await submitRevision(makeDeps(), revision('elm-park', page));
    const response = await get('/elm-park');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
    expect(response.headers.get('etag')).toMatch(/^"[0-9a-f]{8}"$/);
    expect(response.headers.get('cache-tag')).toBeNull();
    expect(response.headers.get('content-security-policy')).toBe(contentSecurityPolicy(ORIGIN));
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await response.text()).toContain('Green &#x26; quiet.');
  });

  it('answers 304 when the ETag matches', async () => {
    await submitRevision(makeDeps(), revision('elm-park', page));
    const etag = (await get('/elm-park')).headers.get('etag') ?? '';
    const response = await get('/elm-park', { headers: { 'if-none-match': `W/${etag}, "other"` } });
    expect(response.status).toBe(304);
    expect(await response.text()).toBe('');
  });

  it('answers HEAD without a body', async () => {
    await submitRevision(makeDeps(), revision('elm-park', page));
    const response = await get('/elm-park', { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
  });

  it('serves from the edge cache until the page is purged', async () => {
    const deps = makeDeps();
    await submitRevision(deps, revision('elm-park', page));
    await (await get('/elm-park')).text();
    // waitUntil(cache.put) may still be running; wait for the entry to appear.
    await expect.poll(() => isCached('/elm-park')).toBe(true);

    await env.CONTENT.put('html/elm-park.html', 'changed behind the cache');
    expect(await (await get('/elm-park')).text()).toContain('Green &#x26; quiet.');

    await caches.default.delete(new Request(`${ORIGIN}/elm-park`));
    expect(await (await get('/elm-park')).text()).toBe('changed behind the cache');
  });

  it('redirects a trailing slash to the canonical path', async () => {
    const response = await get('/elm-park/?a=1', { redirect: 'manual' });
    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe('/elm-park?a=1');
  });

  it('serves the page for no connection, which a browser may keep', async () => {
    await rebuildAll(makeDeps());
    const response = await get('/offline');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).not.toContain('no-store');
    expect(await response.text()).toContain('<h1>No connection</h1>');
  });

  it('renders an HTML 404 for pages that do not exist', async () => {
    for (const path of ['/nowhere', '/a/b/c']) {
      const response = await get(path);
      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).toContain('Page not found');
    }
  });
});

describe('API', () => {
  it('reports health', async () => {
    expect(await (await get('/api/health')).json()).toEqual({ ok: true });
  });

  it('returns a page and its source as JSON', async () => {
    await submitRevision(makeDeps(), revision('elm-park', page));
    const response = await get('/api/pages/elm-park');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({
      page: { slug: 'elm-park', title: 'Elm Park' },
      source: page,
      valid: true,
    });
  });

  it('returns a description page by its storage slug', async () => {
    const text = source({ title: 'Old Town', type: 'description' }, 'Old streets.');
    await submitRevision(makeDeps(), revision('areas/old-town', text));
    expect(await (await get('/api/pages/areas/old-town')).json()).toMatchObject({
      page: { slug: 'areas/old-town', type: 'description' },
      valid: true,
    });
    expect((await get('/api/pages/tags/old-town')).status).toBe(404);
  });

  it('returns JSON 404s under /api', async () => {
    expect((await get('/api/pages/nowhere')).status).toBe(404);
    const response = await get('/api/unknown');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not_found' });
  });

  it('refuses edits from another site', async () => {
    const response = await get('/api/pages/elm-park/revisions', { method: 'POST', body: '{}' });
    expect(response.status).toBe(403);
  });
});

describe('createWorker', () => {
  it('refuses an invalid config', async () => {
    const { createWorker } = await import('../src/index.js');
    const { testConfig } = await import('@local-gazetteer/core/testing');
    expect(() =>
      createWorker({ ...testConfig, site: { ...testConfig.site, timeZone: 'Nowhere/Here' } }),
    ).toThrow(/Invalid gazetteer config/);
  });
});

describe('trailing slashes and unknown paths', () => {
  it.each([
    ['/elm-park/', '/elm-park'],
    ['/elm-park//', '/elm-park'],
    ['/elm-park/?x=1', '/elm-park?x=1'],
    ['/areas/old-town/', '/areas/old-town'],
  ])('redirects %s to %s', async (path, location) => {
    const response = await get(path);
    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe(location);
  });

  it.each(['//evil.example/', '//evil.example/?x=1', '///', '/a/b/c/'])(
    'never redirects %s, so it cannot send readers to another site',
    async (path) => {
      const response = await get(path);
      expect(response.status).toBe(404);
      expect(response.headers.get('location')).toBeNull();
    },
  );
});

describe('one cache entry per page', () => {
  it('stores the page under the configured origin whatever host the reader used', async () => {
    await submitRevision(makeDeps(), revision('elm-park', page));
    await get('/elm-park', undefined, 'http://192.168.1.50:8787');
    expect(await isCached('/elm-park')).toBe(true);
  });

  it('answers HEAD with headers and no body', async () => {
    await submitRevision(makeDeps(), revision('elm-park', page));
    const response = await get('/elm-park', { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toMatch(/^"/);
    expect(await response.text()).toBe('');
  });
});

describe('methods and caching of non-page answers', () => {
  it.each([
    ['/api/health', 'GET'],
    ['/api/nothing', 'GET'],
    ['/api/pages/elm-park/revisions', 'POST'],
  ])('marks %s as not cacheable', async (path, method) => {
    const response = await get(path, { method });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('refuses methods other than GET and HEAD on reading paths', async () => {
    const response = await get('/elm-park', { method: 'POST' });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET, HEAD');
  });

  it('answers 500 without caching when something breaks', async () => {
    const broken = { ...env, DB: undefined } as unknown as typeof env;
    const response = await call(new Request(`${ORIGIN}/api/pages/elm-park`), broken);
    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('answers 500 with the security headers when something throws a value that is no Error', async () => {
    const prepare = () => {
      throw 'D1 is down';
    };
    const broken = { ...env, DB: { prepare } } as unknown as typeof env;
    const response = await call(new Request(`${ORIGIN}/api/pages/elm-park`), broken);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'internal_error' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expectSecurityHeaders(response);
  });
});

describe('the size limit of a request body', () => {
  /** The limit in app.ts. */
  const LIMIT = 1024 * 1024;
  /** The size of the parts in which a stream sends its body. */
  const PART = 64 * 1024;

  /** A sign-in form of exactly this many bytes, with an address that the page refuses. */
  function formOf(bytes: number): Uint8Array {
    const start = 'email=nobody&padding=';
    return new TextEncoder().encode(start.padEnd(bytes, 'x'));
  }

  function post(path: string, body: BodyInit, headers: Record<string, string> = {}) {
    return new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/x-www-form-urlencoded',
        ...headers,
      },
      body,
    });
  }

  // A Request made in a test has no Content-Length unless the test sets it.
  const sized = (path: string, body: Uint8Array) =>
    post(path, body, { 'content-length': String(body.length) });

  /** The body in small parts, as it arrives from a network, and without a Content-Length. */
  function streamed(path: string, body: Uint8Array): Request {
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent < body.length) controller.enqueue(body.slice(sent, (sent += PART)));
        else controller.close();
      },
    });
    return post(path, stream);
  }

  async function expectRefused(response: Response): Promise<void> {
    expect(response.status).toBe(413);
    expect(await response.text()).toBe('The request is too large.');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expectSecurityHeaders(response);
  }

  /** The answer of the sign-in form itself, so the limit let the whole body through. */
  async function expectRead(response: Response): Promise<void> {
    expect(response.status).toBe(400);
    const html = await response.text();
    expect(html).toContain('Enter a whole email address');
    expect(html).toContain('value="nobody"');
  }

  it.each(['/login', '/edit/areas/old-town', '/admin/review/x', '/api/pages/elm-park/revisions'])(
    'refuses a larger body for %s',
    async (path) => {
      await expectRefused(await call(sized(path, formOf(LIMIT + 1))));
    },
  );

  it('reads a body of exactly the limit', async () => {
    await expectRead(await call(sized('/login', formOf(LIMIT))));
  });

  it('refuses a larger body that comes without a Content-Length', async () => {
    const request = streamed('/login', formOf(LIMIT + 1));
    expect(request.headers.get('content-length')).toBeNull();
    await expectRefused(await call(request));
  });

  it('reads a body of exactly the limit that comes without a Content-Length', async () => {
    await expectRead(await call(streamed('/login', formOf(LIMIT))));
  });

  it('stops reading a body without an end', async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(PART));
        sent += PART;
      },
    });
    await expectRefused(await call(post('/login', endless)));
    // The stream can hold a few parts that nobody has read yet.
    expect(sent).toBeLessThan(2 * LIMIT);
  });
});
