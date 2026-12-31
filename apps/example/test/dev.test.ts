import type { Env } from '@local-gazetteer/server';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { changedPages } from '../scripts/dev-content.js';
import { contentRoute } from '../scripts/dev-content-worker.js';
import { CONTENT_PATH, TOKEN_HEADER } from '../scripts/dev-protocol.js';
import { settled } from '../scripts/dev-watch.js';
import type { DevEnv, DevTools } from '../scripts/dev-worker.js';
import { devWorker } from '../scripts/dev-worker.js';

const DEV = { LOCAL_DEV: 'true', DEV_TOKEN: 'secret' } as DevEnv;

function setup(tools: Partial<DevTools> = {}) {
  const answer = new Response('the page', { headers: { 'content-security-policy': 'x' } });
  const inner = vi.fn(async () => answer);
  const rebuild = vi.fn(tools.rebuild ?? (async () => {}));
  const save = vi.fn(async () => 'saved');
  const worker = devWorker({ fetch: inner } as ExportedHandler<Env>, {
    rebuild,
    route: contentRoute(save),
  });
  const ctx = { waitUntil: vi.fn() } as unknown as ExecutionContext;
  const fetch = (env: DevEnv, url = '/', init?: RequestInit) =>
    worker.fetch!(new Request(`http://localhost${url}`, init) as never, env, ctx);
  return { answer, inner, rebuild, save, fetch };
}

const post = (token: string): RequestInit => ({
  method: 'POST',
  headers: { [TOKEN_HEADER]: token },
  body: JSON.stringify({ slug: 'senior-rock', source: 'text' }),
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the Worker of pnpm dev', () => {
  it('renders every page once, before the first answers', async () => {
    let finish = () => {};
    const { rebuild, inner, fetch } = setup({
      rebuild: () => new Promise<void>((resolve) => (finish = resolve)),
    });
    const both = Promise.all([fetch(DEV), fetch(DEV, '/recent')]);
    expect(inner).not.toHaveBeenCalled();
    finish();
    await both;
    await fetch(DEV);
    expect(rebuild).toHaveBeenCalledTimes(1);
    expect(inner).toHaveBeenCalledTimes(3);
  });

  it('gives the answer of the site as it is, with its headers', async () => {
    const { answer, fetch } = setup();
    expect(await fetch(DEV)).toBe(answer);
  });

  it('still answers when a page cannot be rendered', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { answer, fetch } = setup({ rebuild: async () => Promise.reject(new Error('broken')) });
    expect(await fetch(DEV)).toBe(answer);
    expect(log).toHaveBeenCalled();
  });

  it.each([
    ['without LOCAL_DEV', { DEV_TOKEN: 'secret' }],
    ['without a token', { LOCAL_DEV: 'true' }],
    ['with no variables', {}],
  ])('does nothing of its own %s', async (_name, env) => {
    const { rebuild, save, inner, fetch } = setup();
    await fetch(env as DevEnv, CONTENT_PATH, post('secret'));
    expect(inner).toHaveBeenCalled();
    expect(rebuild).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('saves a page of content/ for the holder of the token only', async () => {
    const { save, fetch } = setup();
    expect((await fetch(DEV, CONTENT_PATH, post('guess'))).status).toBe(404);
    expect((await fetch(DEV, CONTENT_PATH)).status).toBe(404);
    expect(save).not.toHaveBeenCalled();
    expect(await (await fetch(DEV, CONTENT_PATH, post('secret'))).text()).toBe('saved');
    expect(save).toHaveBeenCalledWith(DEV, { slug: 'senior-rock', source: 'text' });
  });
});

describe('watching the files', () => {
  it('runs once for the events of one save, and never twice at a time', async () => {
    vi.useFakeTimers();
    const finish: (() => void)[] = [];
    const task = vi.fn(() => new Promise<void>((resolve) => finish.push(resolve)));
    const changed = settled(task, 100);
    changed();
    changed();
    await vi.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledTimes(1);
    changed();
    await vi.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledTimes(1);
    finish[0]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(task).toHaveBeenCalledTimes(2);
  });

  it('goes on after a run that fails', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const task = vi.fn(async () => Promise.reject(new Error('broken')));
    const changed = settled(task, 100);
    changed();
    await vi.advanceTimersByTimeAsync(100);
    changed();
    await vi.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledTimes(2);
  });

  it('reports new and changed pages, and nothing for a removed one', () => {
    const seen = new Map<string, string>();
    const page = { slug: 'a', source: 'one' };
    expect(changedPages(seen, [page])).toEqual([page]);
    expect(changedPages(seen, [page])).toEqual([]);
    expect(changedPages(seen, [])).toEqual([]);
    expect(changedPages(seen, [{ ...page, source: 'two' }])).toHaveLength(1);
  });
});

describe('a deployed site', () => {
  it('holds nothing of pnpm dev', { timeout: 60_000 }, () => {
    const app = path.join(import.meta.dirname, '..');
    const out = mkdtempSync(path.join(tmpdir(), 'gazetteer-deploy-'));
    try {
      // The bundle that `wrangler deploy` would upload. A dry run uploads nothing.
      execFileSync(
        'wrangler',
        ['deploy', '--dry-run', '--outdir', out, '--metafile', path.join(out, 'meta.json')],
        { cwd: app, stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } },
      );
      const { inputs } = JSON.parse(readFileSync(path.join(out, 'meta.json'), 'utf8')) as {
        inputs: Record<string, unknown>;
      };
      const files = Object.keys(inputs);
      expect(files).toContain('src/worker.ts');
      expect(files.filter((file) => file.startsWith('scripts/'))).toEqual([]);
      const bundle = readFileSync(path.join(out, 'worker.js'), 'utf8');
      for (const mark of [CONTENT_PATH, TOKEN_HEADER, 'DEV_TOKEN'])
        expect(bundle).not.toContain(mark);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
