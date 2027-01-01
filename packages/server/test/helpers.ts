import { RecordingPurger, testConfig, testVocabulary } from '@local-gazetteer/core/testing';
import type { QueuedTarget, RevisionRecord } from '@local-gazetteer/core';
import { env } from 'cloudflare:workers';
import {
  D1AnswerRepository,
  D1PageRepository,
  D1PhotoRepository,
  D1QuestionRepository,
  D1RenderQueue,
  R2HtmlStore,
} from '../src/index.js';
import type { PublishDeps, RevisionInput } from '../src/index.js';

export const ORIGIN = 'https://anytown.example';

export function makeDeps(
  overrides: Partial<PublishDeps> = {},
): PublishDeps & { purger: RecordingPurger } {
  let id = 0;
  let clock = Date.parse('2026-06-01T12:00:00.000Z');
  return {
    config: testConfig,
    assets: { stylesheets: ['/assets/theme-test.css'] },
    vocabulary: testVocabulary,
    repo: new D1PageRepository(env.DB),
    photos: new D1PhotoRepository(env.DB),
    questions: new D1QuestionRepository(env.DB),
    answers: new D1AnswerRepository(env.DB),
    html: new R2HtmlStore(env.CONTENT),
    queue: new D1RenderQueue(env.DB),
    purger: new RecordingPurger(),
    now: () => new Date((clock += 60_000)),
    newId: () => `rev-${String(++id).padStart(4, '0')}`,
    ...overrides,
  } as PublishDeps & { purger: RecordingPurger };
}

export const admin = {
  id: 'system',
  trustLevel: 'admin',
  publishedEditCount: 0,
  status: 'active',
} as const;

export function source(fields: Record<string, string>, body = ''): string {
  const lines = Object.entries(fields).map(([k, v]) => `${k}: ${v}`);
  return `---\n${lines.join('\n')}\n---\n\n${body}`;
}

export function revision(
  slug: string,
  src: string,
  overrides: Partial<RevisionInput> = {},
): RevisionInput {
  return { slug, source: src, summary: 'test edit', author: admin, ...overrides };
}

/** A version that isn't hidden. Fails the test without one. */
export async function readVersion(id: string | undefined): Promise<RevisionRecord> {
  const version = await new D1PageRepository(env.DB).getRevision(id ?? '');
  if (!version || version.hidden) throw new Error(`There is no version "${id}" to read`);
  return version;
}

export interface QueueRow {
  key: string;
  attempts: number;
  retry_at: number;
}

/** The pages in the render queue, in the order they came. */
export async function queueRows(): Promise<QueueRow[]> {
  const { results } = await env.DB.prepare(
    'SELECT key, attempts, retry_at FROM render_queue ORDER BY id',
  ).all<QueueRow>();
  return results;
}

export const waitingKeys = async () => (await queueRows()).map((r) => r.key);

/** Queues pages without a change that asks for them. */
export async function enqueue(...targets: QueuedTarget[]): Promise<void> {
  await new D1RenderQueue(env.DB).addStatement(targets).run();
}

/** A place in the code where one request waits until the test lets it go on. */
export interface Pause {
  /** Waits until `work` stops at the pause. Fails the test if `work` ends without that. */
  reachedBy: (work: Promise<unknown>) => Promise<void>;
  resume: () => void;
}

function pause<T extends object>(
  target: T,
  method: keyof T & string,
  moment: 'before' | 'after',
): Pause {
  let arrive = () => {};
  let resume = () => {};
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const released = new Promise<void>((resolve) => (resume = resolve));
  const original = (target[method] as (...args: unknown[]) => Promise<unknown>).bind(target);
  const stop = async () => {
    arrive();
    await released;
  };
  Object.assign(target, {
    [method]: async (...args: unknown[]) => {
      if (moment === 'before') await stop();
      const result = await original(...args);
      if (moment === 'after') await stop();
      return result;
    },
  });
  return {
    resume: () => resume(),
    reachedBy: (work) =>
      Promise.race([
        reached,
        work.then(() => {
          throw new Error(`The request ended and never got to the pause ${moment} ${method}`);
        }),
      ]),
  };
}

/** Stops every call of `method` before it starts. */
export const pauseBefore = <T extends object>(target: T, method: keyof T & string) =>
  pause(target, method, 'before');

/** Stops every call of `method` after it read its result. */
export const pauseAfter = <T extends object>(target: T, method: keyof T & string) =>
  pause(target, method, 'after');

/**
 * Stops the next request right after it read this, as if another request came in between. `skip`
 * calls go through before that.
 */
export function pauseNext<T extends object>(target: T, method: keyof T & string, skip = 0) {
  let arrive = () => {};
  let resume = () => {};
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const released = new Promise<void>((resolve) => (resume = resolve));
  const original = target[method] as (...args: unknown[]) => Promise<unknown>;
  let calls = 0;
  Object.assign(target, {
    async [method](this: T, ...args: unknown[]) {
      const isPaused = calls++ === skip;
      const result = await original.apply(this, args);
      if (isPaused) {
        arrive();
        await released;
      }
      return result;
    },
  });
  return {
    reached,
    resume: () => {
      Object.assign(target, { [method]: original });
      resume();
    },
  };
}
