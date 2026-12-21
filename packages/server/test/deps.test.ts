import { testConfig } from '@local-gazetteer/core/testing';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { D1PageRepository, R2HtmlStore, createPublishDeps, loadAssets } from '../src/index.js';

const fetcher = (respond: () => Promise<Response>) => ({ fetch: respond }) as unknown as Fetcher;

describe('loadAssets', () => {
  it('reads the manifest from the assets binding once', async () => {
    let calls = 0;
    const assets = fetcher(async () => {
      calls++;
      return Response.json({ stylesheets: ['/assets/theme-abc.css'] });
    });
    expect(await loadAssets({ ASSETS: assets })).toEqual({
      stylesheets: ['/assets/theme-abc.css'],
    });
    await loadAssets({ ASSETS: assets });
    expect(calls).toBe(1);
  });

  it.each([
    ['there is no assets binding', undefined],
    ['the manifest is missing', fetcher(async () => new Response('', { status: 404 }))],
    ['the fetch fails', fetcher(async () => Promise.reject(new Error('down')))],
  ])('falls back to no stylesheets when %s', async (_name, assets) => {
    expect(await loadAssets({ ASSETS: assets })).toEqual({ stylesheets: [] });
  });

  it('tries again after a failed read instead of keeping the fallback', async () => {
    let calls = 0;
    const assets = fetcher(async () =>
      ++calls === 1
        ? new Response('', { status: 503 })
        : Response.json({ stylesheets: ['/assets/theme-abc.css'] }),
    );
    expect(await loadAssets({ ASSETS: assets })).toEqual({ stylesheets: [] });
    expect(await loadAssets({ ASSETS: assets })).toEqual({
      stylesheets: ['/assets/theme-abc.css'],
    });
  });
});

describe('createPublishDeps', () => {
  it('wires D1, R2 and the clock from bindings', async () => {
    const deps = await createPublishDeps(env, testConfig, {
      origin: 'https://anytown.example',
      cache: null,
    });
    expect(deps.repo).toBeInstanceOf(D1PageRepository);
    expect(deps.html).toBeInstanceOf(R2HtmlStore);
    expect(deps.assets).toEqual({ stylesheets: [] });
    expect(deps.newId()).toMatch(/^[0-9a-f-]{36}$/);
    expect(deps.now()).toBeInstanceOf(Date);
  });

  it('uses assets passed in by the caller', async () => {
    const assets = { stylesheets: ['/x.css'] };
    expect(
      (
        await createPublishDeps(env, testConfig, {
          origin: 'https://a.example',
          cache: null,
          assets,
        })
      ).assets,
    ).toBe(assets);
  });
});
