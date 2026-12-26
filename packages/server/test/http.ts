import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import type { TrustLevel } from '@local-gazetteer/core';
import { sessionEnd } from '@local-gazetteer/core';
import { D1AccountRepository } from '../src/index.js';
import { randomToken, sha256Hex } from '../src/accounts.js';
import { ORIGIN } from './helpers.js';
import worker from './worker.js';

type Handler = { fetch?: unknown };

/**
 * Calls a Worker and waits for its background work, so nothing still runs when the next
 * test resets storage. Reads the whole body for the same reason.
 */
export async function call(
  request: Request,
  bindings: typeof env = env,
  handler: Handler = worker,
): Promise<Response> {
  const ctx = createExecutionContext();
  const fetchHandler = handler.fetch as (
    r: Request,
    e: typeof env,
    c: ExecutionContext,
  ) => Promise<Response>;
  const response = await fetchHandler(request, bindings, ctx);
  const body = await response.arrayBuffer();
  await waitOnExecutionContext(ctx);
  return new Response([101, 204, 205, 304].includes(response.status) ? null : body, response);
}

export interface Visitor {
  id: string;
  cookie: string;
  csrf: string;
}

/** Creates an account with a session, as if it had signed in. */
export async function signedIn(
  trustLevel: TrustLevel = 'trusted',
  options: { id?: string; name?: string; status?: 'active' | 'suspended'; origin?: string } = {},
): Promise<Visitor> {
  const id = options.id ?? `u-${trustLevel}`;
  await env.DB.prepare(
    `INSERT INTO users (id, display_name, email, trust_level, status, created_at)
     VALUES (?, ?, ?, ?, 'active', '2026-01-01T00:00:00.000Z')`,
  )
    .bind(id, options.name ?? `Editor ${id}`, `${id}@anytown.example`, trustLevel)
    .run();
  const token = randomToken();
  const csrf = randomToken();
  const now = new Date();
  await new D1AccountRepository(env.DB).createSession({
    idHash: await sha256Hex(token),
    accountId: id,
    csrfToken: csrf,
    createdAt: now.toISOString(),
    expiresAt: sessionEnd(now, now),
  });
  // As an admin does it, so the session ends too. The database gives a suspended account none.
  if (options.status === 'suspended')
    await env.DB.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").bind(id).run();
  const secure = (options.origin ?? ORIGIN).startsWith('https:');
  return { id, cookie: `${secure ? '__Host-session' : 'session'}=${token}`, csrf };
}

export interface RequestOptions {
  visitor?: Visitor | null;
  origin?: string;
  /** The Origin header. Defaults to the request's own origin. Null leaves it out. */
  originHeader?: string | null;
  /** The address that Cloudflare reports for the client. Without it, there is no header. */
  client?: string;
  bindings?: typeof env;
  handler?: Handler;
}

export function get(path: string, options: RequestOptions = {}): Promise<Response> {
  const origin = options.origin ?? ORIGIN;
  const headers = new Headers();
  if (options.visitor) headers.set('cookie', options.visitor.cookie);
  if (options.client) headers.set('cf-connecting-ip', options.client);
  return call(new Request(`${origin}${path}`, { headers }), options.bindings, options.handler);
}

/** Posts a form, with the visitor's CSRF token unless the form sets its own. */
export function postForm(
  path: string,
  form: Record<string, string>,
  options: RequestOptions = {},
): Promise<Response> {
  const origin = options.origin ?? ORIGIN;
  const headers = new Headers({ 'content-type': 'application/x-www-form-urlencoded' });
  if (options.visitor) headers.set('cookie', options.visitor.cookie);
  if (options.client) headers.set('cf-connecting-ip', options.client);
  const originHeader = options.originHeader === undefined ? origin : options.originHeader;
  if (originHeader !== null) headers.set('origin', originHeader);
  const body = new URLSearchParams({
    ...(options.visitor ? { csrf: options.visitor.csrf } : {}),
    ...form,
  });
  return call(
    new Request(`${origin}${path}`, { method: 'POST', headers, body }),
    options.bindings,
    options.handler,
  );
}
