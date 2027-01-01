import { createExecutionContext, createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import {
  CHECK_AFTER_DISMISSAL,
  CHECK_AGAIN_AFTER,
  CONFIRM_AFTER,
  RECHECK_BROKEN_AFTER,
} from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  D1HiddenVersions,
  D1PageRepository,
  checkExternalLinks,
  createWorker,
  rebuildAll,
  submitRevision,
} from '../src/index.js';
import type { LinkNetwork } from '../src/index.js';
import { CHECKS_PER_RUN, LINKS_PER_PAGE, REQUESTS_PER_RUN } from '../src/link-checks.js';
import { D1ExternalLinks, HOLD_MS } from '../src/link-repository.js';
import { lookOf } from '../src/site-rebuild.js';
import { makeDeps, pauseAfter, revision, source } from './helpers.js';
import { get, postForm, signedIn } from './http.js';
import { fakeNetwork } from './link-network.js';

const LIST = '/admin/links';
const GONE = 'https://gone.example/mill';
const FINE = 'https://fine.example/mill';
const HOUR = 60 * 60 * 1000;
const START = Date.parse('2026-06-01T12:00:00.000Z');
const deps = makeDeps({ newId: () => crypto.randomUUID() });
const links = () => new D1ExternalLinks(env.DB);

afterEach(() => {
  vi.restoreAllMocks();
});

const write = async (slug: string, body: string, title = `Page ${slug}`) => {
  const src = source({ title, type: 'topic' }, body);
  const result = await submitRevision(deps, revision(slug, src), { render: false });
  if (!result.ok) throw new Error(result.errors.join());
  return result.revisionId;
};

/** One run of the job at a time in milliseconds after the start. */
const run = (after: number, network: LinkNetwork | null, config = testConfig) =>
  checkExternalLinks(env.DB, config, network, () => new Date(START + after));

interface Row {
  id: string;
  address: string;
  failures: number;
  checked_at: number | null;
  tried_at: number;
  next_check_at: number;
}
const rows = async () =>
  (await env.DB.prepare('SELECT * FROM external_links ORDER BY address').all<Row>()).results;
const addresses = async () => (await rows()).map((row) => row.address);
const rowOf = async (address: string) => {
  const row = (await rows()).find((r) => r.address === address);
  if (!row) throw new Error(`${address} is not in the table`);
  return row;
};
const broken = async () => (await links().listBroken(10)).map((link) => link.address);

/** Runs the job until `GONE` counts as broken, and returns the time of the last run. */
async function breakLink(network = fakeNetwork({ [GONE]: 404 }), from = 0) {
  for (const i of [0, 1, 2]) await run(from + i * CONFIRM_AFTER, network);
  return from + 2 * CONFIRM_AFTER;
}

describe('the addresses in published pages', () => {
  it('follow an edit, a restore and an edit that waits', async () => {
    await write('mill', `[a](${GONE}) and [b](${FINE}#part)`);
    // A publish does nothing for them.
    expect(await addresses()).toEqual([]);
    await run(0, null);
    expect(await addresses()).toEqual([FINE, GONE]);

    await write('mill', `[b](${FINE})`);
    await run(1, null);
    expect(await addresses()).toEqual([FINE]);

    await write('mill', `[a](${GONE}) and [b](${FINE}#part)`);
    await run(2, null);
    expect(await addresses()).toEqual([FINE, GONE]);

    const author = {
      id: 'u-new',
      trustLevel: 'new',
      publishedEditCount: 0,
      status: 'active',
    } as const;
    await signedIn('new');
    const waiting = source({ title: 'Page mill', type: 'topic' }, '[x](https://spam.example/)');
    const held = await submitRevision(deps, revision('mill', waiting, { author }));
    expect(held).toMatchObject({ status: 'pending' });
    await run(3, null);
    expect(await addresses()).toEqual([FINE, GONE]);
  });

  it('need nothing from a full rebuild, and change nothing that it stores', async () => {
    await write('mill', `[a](${GONE})`);
    await run(0, null);
    const version = await new D1PageRepository(env.DB).siteVersion();
    await breakLink();
    expect(await new D1PageRepository(env.DB).siteVersion()).toBe(version);
    await rebuildAll(deps);
    expect(await broken()).toEqual([GONE]);
  });

  it('are read again if the database goes back to an earlier state', async () => {
    const first = await write('mill', `[a](${GONE})`);
    await write('mill', `[b](${FINE})`);
    await run(0, null);
    await env.DB.prepare('UPDATE pages SET current_revision_id = ?').bind(first).run();
    await run(1, null);
    expect(await addresses()).toEqual([GONE]);
  });

  it('leave out what the job may never open', async () => {
    await write(
      'mill',
      `[a](http://127.0.0.1/) [b](http://printer.local/) [c](https://dot:x@a.example/) ` +
        `[d](http://anytown.example/) [e](https://a.example:8443/) [f](/mill) [g](${FINE})`,
    );
    await run(0, null);
    expect(await addresses()).toEqual([FINE]);
  });

  it('keep one row for an address on many pages, until the last one leaves it out', async () => {
    await write('mill', `[a](${GONE})`);
    await write('pond', `[a](${GONE}) [again](${GONE}#x)`);
    await run(0, null);
    expect(await addresses()).toEqual([GONE]);
    await write('mill', 'None.');
    await run(1, null);
    expect(await addresses()).toEqual([GONE]);
    await write('pond', 'None.');
    await run(2, null);
    expect(await addresses()).toEqual([]);
  });

  it('start from nothing if they leave the site and come back', async () => {
    await write('mill', `[a](${GONE})`);
    const last = await breakLink();
    expect(await broken()).toEqual([GONE]);
    await write('mill', 'None.');
    await run(last + 1, null);
    await write('mill', `[a](${GONE})`);
    await run(last + 2, null);
    expect(await rowOf(GONE)).toMatchObject({ failures: 0, checked_at: null });
    expect(await broken()).toEqual([]);
  });

  it('never come from an old version, if a page changes while a job reads it', async () => {
    await write('mill', `[a](${GONE})`);
    const [old] = await links().unreadPages('', 10);
    if (!old) throw new Error('no page');
    await write('mill', `[b](${FINE})`);
    await run(0, null);
    await links().storeLinks([{ ...old, links: [{ address: GONE, host: 'gone.example' }] }]);
    expect(await addresses()).toEqual([FINE]);
    expect(await links().unreadPages('', 10)).toEqual([]);
  });

  it('come from every page of a large site, in parts', async () => {
    for (let i = 0; i < 60; i++) await write(`page-${i}`, `[a](https://site-${i}.example/)`);
    const read = vi.spyOn(D1ExternalLinks.prototype, 'unreadPages');
    await run(0, null);
    expect(read).toHaveBeenCalledTimes(2);
    expect(await addresses()).toHaveLength(60);
  });
});

describe('pages that are hard to read', () => {
  const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});
  const many = (count: number, name: string) =>
    Array.from({ length: count }, (_, i) => `<https://${name}.example/${'x'.repeat(80)}${i}>`).join(
      ' ',
    );

  it('give only so many links each, and are stored in parts of a limited size', async () => {
    const stored = vi.spyOn(D1ExternalLinks.prototype, 'storeLinks');
    for (let i = 0; i < 8; i++) await write(`page-${i}`, many(LINKS_PER_PAGE + 20, `site-${i}`));
    await write('small', `[a](${GONE})`);
    await run(0, null);
    await run(1, null);
    expect(await addresses()).toHaveLength(8 * LINKS_PER_PAGE + 1);
    expect(stored.mock.calls.length).toBeGreaterThan(2);
    for (const [pages] of stored.mock.calls)
      if (pages.length > 1) expect(JSON.stringify(pages).length).toBeLessThan(250_000);
  });

  it('do not stop the others if one can’t be stored, and neither do the checks', async () => {
    for (const slug of ['ash', 'bad', 'elm']) await write(slug, `<https://${slug}.example/>`);
    const logged = quiet();
    const store = D1ExternalLinks.prototype.storeLinks;
    vi.spyOn(D1ExternalLinks.prototype, 'storeLinks').mockImplementation(async function (
      this: D1ExternalLinks,
      pages,
    ) {
      if (pages.some(({ slug }) => slug === 'bad')) throw new Error('too long');
      return store.call(this, pages);
    });
    const network = fakeNetwork();
    await run(0, network);
    expect(network.asked.sort()).toEqual([
      'HEAD https://ash.example/',
      'HEAD https://elm.example/',
    ]);
    expect(logged).toHaveBeenCalledOnce();
  });

  it('do not stop the others if the text of one can’t be read', async () => {
    for (const slug of ['ash', 'bad', 'elm']) await write(slug, `<https://${slug}.example/>`);
    const logged = quiet();
    const unread = D1ExternalLinks.prototype.unreadPages;
    vi.spyOn(D1ExternalLinks.prototype, 'unreadPages').mockImplementation(async function (
      this: D1ExternalLinks,
      ...args
    ) {
      const pages = await unread.apply(this, args);
      // No text is known that the parser can't read, so this one breaks whoever looks at it.
      const source = new Proxy({} as never, {
        get: (_, key) => {
          if (key === 'length') return 9;
          throw new Error('broken');
        },
      });
      return pages.map((page) => (page.slug === 'bad' ? { ...page, source } : page));
    });
    await run(0, null);
    expect(await addresses()).toEqual(['https://ash.example/', 'https://elm.example/']);
    expect(logged).toHaveBeenCalledOnce();
  });

  it('do not stop the checks if none can be read', async () => {
    await write('mill', `[a](${GONE})`);
    await run(0, null);
    const logged = quiet();
    vi.spyOn(D1ExternalLinks.prototype, 'unreadPages').mockRejectedValue(new Error('D1 is down'));
    const network = fakeNetwork();
    await run(1, network);
    expect(network.asked).toEqual([`HEAD ${GONE}`]);
    expect(logged).toHaveBeenCalledOnce();
  });

  it('wait for the next run after a lot of text', async () => {
    const long = `\`\`\`\n${'x'.repeat(37_500)}\n\`\`\`\n\n`;
    for (let i = 10; i < 26; i++) await write(`page-${i}`, `${long}<https://site-${i}.example/>`);
    await run(0, null);
    const first = (await addresses()).length;
    expect(first).toBeGreaterThan(5);
    expect(first).toBeLessThan(16);
    await run(1, null);
    expect(await addresses()).toHaveLength(16);
  });
});

describe('links without a page', () => {
  it('leave when the entry of their page is retired, and come back with it', async () => {
    const text = source({ title: 'Old Town', type: 'description' }, `[a](${GONE})`);
    await submitRevision(deps, revision('areas/old-town', text), { render: false });
    const last = await breakLink();
    const setStatus = (status: string) =>
      env.DB.prepare("UPDATE vocabulary SET status = ? WHERE kind = 'area' AND slug = 'old-town'")
        .bind(status)
        .run();
    await setStatus('retired');
    const network = fakeNetwork({ [GONE]: 404 });
    await run(last + RECHECK_BROKEN_AFTER, network);
    expect(network.asked).toEqual([]);
    expect(await addresses()).toEqual([]);
    await setStatus('active');
    await run(last + RECHECK_BROKEN_AFTER + 1, null);
    expect(await rowOf(GONE)).toMatchObject({ failures: 0 });
  });

  it('leave if the database no longer has the page', async () => {
    await write('mill', `[a](${GONE})`);
    await run(0, null);
    await env.DB.prepare(
      "INSERT INTO external_link_uses (link_id, page_slug) SELECT id, 'lost' FROM external_links",
    ).run();
    await env.DB.prepare("INSERT INTO external_link_reads VALUES ('lost', 'r-lost')").run();
    await write('mill', 'None.');
    await run(1, null);
    expect(await addresses()).toEqual([]);
    const reads = env.DB.prepare('SELECT page_slug FROM external_link_reads');
    expect((await reads.all()).results).toEqual([{ page_slug: 'mill' }]);
  });

  it('keep their state if they move to a page that the job reads much later', async () => {
    const slugs = Array.from({ length: 60 }, (_, i) => `page-${String(i).padStart(2, '0')}`);
    for (const slug of slugs) await write(slug, 'None.');
    await write('page-00', `[a](${GONE})`);
    const last = await breakLink();
    for (const slug of slugs) await write(slug, slug === 'page-59' ? `[a](${GONE})` : 'Other.');
    await run(last + 1, null);
    expect(await links().listBroken(10)).toMatchObject([
      { address: GONE, pages: [{ slug: 'page-59' }] },
    ]);
  });
});

describe('the requests of one run', () => {
  /** Sites that send every request on to five more hosts, and then say that the page is gone. */
  const mazes = () => {
    const network = fakeNetwork();
    return {
      ...network,
      fetch: async (address: string, init: RequestInit) => {
        await network.fetch(address, init);
        const [, site = '', step = '0'] = /\/\/(\w+?)(?:-\w+-(\d))?\./.exec(address) ?? [];
        const next = `https://${site}-${init.method?.toLowerCase()}-${Number(step) + 1}.example/`;
        return step === '5'
          ? new Response(null, { status: 404 })
          : new Response(null, { status: 302, headers: { location: next } });
      },
    };
  };
  const used = (network: ReturnType<typeof fakeNetwork>) =>
    network.asked.length + 2 * network.lookups.length;

  it('have a limit, and a link that got none is due at once', async () => {
    const sites = Array.from({ length: CHECKS_PER_RUN }, (_, i) => `<https://s${i}.example/>`);
    await write('mill', sites.join(' '));
    const network = mazes();
    await run(0, network);
    expect(used(network)).toBeLessThanOrEqual(REQUESTS_PER_RUN);
    const unchecked = (await rows()).filter((row) => row.checked_at === null);
    expect(unchecked.length).toBeGreaterThan(5);
    expect(unchecked.length).toBeLessThan(CHECKS_PER_RUN - 5);
    for (const row of unchecked) expect(row).toMatchObject({ next_check_at: START, failures: 0 });
    await run(HOUR, fakeNetwork());
    expect((await rows()).filter((row) => row.checked_at === null)).toEqual([]);
  });

  it('can end early at the limit of the Worker, and no link then counts as checked', async () => {
    const sites = Array.from({ length: 20 }, (_, i) => `<https://s${i}.example/>`);
    await write('mill', sites.join(' '));
    const working = fakeNetwork();
    let left = 7;
    const network = {
      ...working,
      fetch: async (address: string, init: RequestInit) => {
        if (left-- <= 0) throw new Error('Too many subrequests.');
        return working.fetch(address, init);
      },
    };
    await run(0, network);
    expect((await rows()).filter((row) => row.checked_at !== null)).toHaveLength(7);
    await run(HOUR, fakeNetwork());
    expect((await rows()).filter((row) => row.checked_at === null)).toEqual([]);
  });

  it('reach a host only once, also through redirects of other links', async () => {
    const victim = 'https://victim.example/page';
    await write('mill', '<https://r1.example/> <https://r2.example/> <https://r3.example/>');
    const to = { to: victim };
    const network = fakeNetwork({
      'https://r1.example/': to,
      'https://r2.example/': to,
      'https://r3.example/': { to: 'https://www.victim.example/' },
    });
    const ofVictim = () => network.asked.filter((request) => request.includes('victim'));
    await run(0, network);
    expect(ofVictim()).toHaveLength(1);
    expect((await rows()).filter((row) => row.checked_at !== null)).toHaveLength(1);
    await run(HOUR, network);
    await run(2 * HOUR, network);
    expect(ofVictim()).toHaveLength(3);
    expect((await rows()).filter((row) => row.checked_at === null)).toEqual([]);
  });

  it('go to a host for its own link first, and not for a redirect', async () => {
    const own = 'https://victim.example/own';
    await write('mill', `<https://a.example/> <${own}>`);
    const network = fakeNetwork({ 'https://a.example/': { to: 'https://victim.example/page' } });
    await run(0, network);
    expect(network.asked.sort()).toEqual(['HEAD https://a.example/', `HEAD ${own}`]);
    expect(await rowOf('https://a.example/')).toMatchObject({ checked_at: null });
  });
});

describe('the checks', () => {
  it('list a link only after it failed on three different days', async () => {
    await write('mill', `[a](${GONE}) [b](${FINE})`);
    const network = fakeNetwork({ [GONE]: 404 });
    await run(0, network);
    // Every hour of the days in between, nothing happens.
    for (const hour of [1, 2, 24, 48]) await run(hour * HOUR, network);
    expect((await rowOf(GONE)).failures).toBe(1);
    await run(CONFIRM_AFTER, network);
    expect(await broken()).toEqual([]);
    await run(2 * CONFIRM_AFTER, network);
    expect(await links().listBroken(10)).toMatchObject([
      {
        address: GONE,
        problem: 'not-found',
        failingSince: new Date(START).toISOString(),
        checkedAt: new Date(START + 2 * CONFIRM_AFTER).toISOString(),
        pages: [{ slug: 'mill', title: 'Page mill' }],
      },
    ]);
    expect(await links().countBroken()).toBe(1);
    expect(network.asked.filter((request) => request === `HEAD ${FINE}`)).toHaveLength(1);
    expect((await rowOf(FINE)).next_check_at).toBe(START + CHECK_AGAIN_AFTER);
  });

  it('forget a site that answered 404 once, and take a link off that works again', async () => {
    await write('mill', `[a](${GONE})`);
    await run(0, fakeNetwork({ [GONE]: 404 }));
    await run(CONFIRM_AFTER, fakeNetwork());
    expect(await rowOf(GONE)).toMatchObject({ failures: 0 });
    const from = CONFIRM_AFTER + CHECK_AGAIN_AFTER;
    const last = await breakLink(undefined, from);
    expect(await broken()).toEqual([GONE]);
    await run(last + RECHECK_BROKEN_AFTER, fakeNetwork());
    expect(await broken()).toEqual([]);
  });

  it('open one link of a host in each run, the longest untried one first', async () => {
    const all = ['a', 'b', 'c'].map((name) => `https://www.one.example/${name}`);
    await write('mill', [...all, 'https://one.example/d', FINE].map((a) => `<${a}>`).join(' '));
    const asked: string[] = [];
    for (let hour = 0; hour < 4; hour++) {
      const network = fakeNetwork();
      await run(hour * HOUR, network);
      // The same hour again, as with two cron triggers.
      await run(hour * HOUR + 60_000, network);
      const ofHost = network.asked.filter((request) => request.includes('one.example'));
      expect(ofHost).toHaveLength(1);
      asked.push(...ofHost);
    }
    expect(new Set(asked).size).toBe(4);
    expect(asked.sort()).toEqual([
      'HEAD https://one.example/d',
      ...all.map((address) => `HEAD ${address}`),
    ]);
  });

  it('are at most so many in one run', async () => {
    const many = Array.from({ length: CHECKS_PER_RUN + 5 }, (_, i) => `<https://s${i}.example/>`);
    await write('mill', many.join(' '));
    const network = fakeNetwork();
    await run(0, network);
    expect(network.asked).toHaveLength(CHECKS_PER_RUN);
    await run(HOUR, network);
    expect(new Set(network.asked).size).toBe(CHECKS_PER_RUN + 5);
  });

  it('never happen twice if two jobs run at once', async () => {
    await write('mill', `[a](${GONE}) [b](${FINE})`);
    const network = fakeNetwork({ [GONE]: 404 });
    await Promise.all([run(0, network), run(0, network), run(5, network)]);
    expect(network.asked.sort()).toEqual([`GET ${GONE}`, `HEAD ${FINE}`, `HEAD ${GONE}`]);
    expect((await rowOf(GONE)).failures).toBe(1);
  });

  it('go on an hour later if a job stops halfway', async () => {
    await write('mill', `[a](${GONE})`);
    await run(0, null);
    // This job takes the link and never gets further.
    const [taken] = await links().take(10, START);
    expect(taken?.address).toBe(GONE);
    const network = fakeNetwork();
    await run(HOLD_MS - 1, network);
    expect(network.asked).toEqual([]);
    await run(HOUR, network);
    expect(network.asked).toEqual([`HEAD ${GONE}`]);
    // Its result comes after all, and doesn't count any more.
    const late = {
      failures: 1,
      problem: 'not-found',
      failingSince: START,
      nextCheckAt: 0,
    } as const;
    if (taken) await links().store(taken, late, START + 2 * HOUR);
    expect(await rowOf(GONE)).toMatchObject({ failures: 0, checked_at: START + HOUR });
  });

  it('go on after a link whose result can’t be stored', async () => {
    await write('mill', `[a](${GONE}) [b](${FINE})`);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(D1ExternalLinks.prototype, 'store').mockRejectedValueOnce(new Error('D1 is down'));
    await run(0, fakeNetwork());
    expect((await rows()).filter((row) => row.checked_at !== null)).toHaveLength(1);
    expect(logged).toHaveBeenCalledOnce();
    // The log has the id and no address.
    expect(String(logged.mock.calls[0]?.[0])).not.toContain('example');
  });

  it('do not happen if the site turned them off', async () => {
    await write('mill', `[a](${GONE})`);
    const network = fakeNetwork();
    await run(0, network, { ...testConfig, checkExternalLinks: false });
    expect(network.asked).toEqual([]);
    expect(await addresses()).toEqual([]);
  });
});

describe('the scheduled job', () => {
  async function schedule(
    options: Parameters<typeof createWorker>[1],
    { bindings = env as object, cron = '17 * * * *' } = {},
  ) {
    const { scheduled } = createWorker(testConfig, options);
    const controller = createScheduledController({ cron });
    await scheduled?.(controller, bindings as never, createExecutionContext());
  }

  it('checks links once an hour, and not with the trigger of a rebuild', async () => {
    await write('mill', `[a](${GONE})`);
    const linkNetwork = fakeNetwork();
    await schedule({ linkNetwork }, { cron: '* * * * *' });
    expect(linkNetwork.asked).toEqual([]);
    await schedule({ linkNetwork });
    expect(linkNetwork.asked).toEqual([`HEAD ${GONE}`]);
  });

  it('opens nothing on a local development server', async () => {
    await write('mill', `[a](${GONE})`);
    const fetched = vi.spyOn(globalThis, 'fetch');
    await schedule({}, { bindings: { ...env, LOCAL_DEV: 'true' } });
    expect(fetched).not.toHaveBeenCalled();
    expect(await rowOf(GONE)).toMatchObject({ checked_at: null, tried_at: 0 });
  });

  it('does its other work although the links fail', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(D1ExternalLinks.prototype, 'unreadPages').mockRejectedValue(new Error('no table'));
    await schedule({ linkNetwork: fakeNetwork() });
    expect(logged).toHaveBeenCalledWith('reading the links of the pages failed', expect.any(Error));
    vi.spyOn(D1ExternalLinks.prototype, 'take').mockRejectedValue(new Error('no table'));
    await schedule({ linkNetwork: fakeNetwork() });
    expect(logged).toHaveBeenCalledWith(
      'checking the links to other sites failed',
      expect.any(Error),
    );
  });

  it('opens nothing for a publish, a preview or a visit to the list', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch');
    const visitor = await signedIn();
    for (const action of ['preview', 'publish'])
      await postForm(
        '/edit/mill',
        { title: 'Mill', type: 'topic', body: `[a](${GONE})`, action },
        { visitor },
      );
    expect((await get(LIST, { visitor })).status).toBe(200);
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe('the list', () => {
  const open = async (visitor: Awaited<ReturnType<typeof signedIn>> | null) =>
    get(LIST, { visitor });

  it('is for everyone who reviews edits', async () => {
    expect((await open(null)).headers.get('location')).toBe('/login?next=%2Fadmin%2Flinks');
    const levels = { new: 403, trusted: 200, moderator: 200, admin: 200 } as const;
    for (const [level, status] of Object.entries(levels)) {
      const visitor = await signedIn(level as keyof typeof levels);
      const response = await open(visitor);
      expect(response.status, level).toBe(status);
      expect(response.headers.get('cache-control')).toBe('no-store');
      if (level !== 'new') continue;
      await breakSomething();
      const refused = await postForm(LIST, { works: (await rowOf(GONE)).id }, { visitor });
      expect(refused.status).toBe(403);
      expect(await broken()).toEqual([GONE]);
    }
  });

  async function breakSomething() {
    await write('mill', `[a](${GONE})`);
    await breakLink();
  }

  it('has the pages of each link, and the menu has the number', async () => {
    await write('pond', `[a](${GONE})`, 'The Pond');
    await write('mill', `[a](${GONE})`, 'A Mill');
    await breakLink();
    const html = await (await open(await signedIn())).text();
    expect(html).toMatch(/Broken links \(1<span/);
    expect([...html.matchAll(/<a href="(\/edit\/\w+)">Edit “(.*?)”/g)].map((m) => m[2])).toEqual([
      'A Mill',
      'The Pond',
    ]);
  });

  it('names a few pages of a link that many have, and says how many there are', async () => {
    for (let i = 10; i < 35; i++) await write(`page-${i}`, `[a](${GONE})`);
    await breakLink();
    const [link] = await links().listBroken(10);
    expect(link?.pageCount).toBe(25);
    expect(link?.pages.map(({ slug }) => slug)).toEqual(
      Array.from({ length: 20 }, (_, i) => `page-${i + 10}`),
    );
    expect(await (await open(await signedIn())).text()).toContain('<li>and 5 more pages</li>');
  });

  it('has a hundred links, and says it if there are more', async () => {
    await write(
      'mill',
      Array.from({ length: 101 }, (_, i) => `<https://s${i}.example/>`).join(' '),
    );
    await run(0, null);
    await env.DB.prepare(
      `UPDATE external_links SET failures = 3, problem = 'no-host', failing_since = ${START}, checked_at = ${START}`,
    ).run();
    const visitor = await signedIn();
    const html = await (await open(visitor)).text();
    expect(html.match(/name="works"/g)).toHaveLength(100);
    expect(html).toContain('There are more broken links.');
    await postForm(LIST, { works: (await rows())[0]?.id ?? '' }, { visitor });
    expect(await (await open(visitor)).text()).not.toContain('There are more broken links.');
  });

  it('leaves out a page at once when someone edits it', async () => {
    await breakSomething();
    await write('mill', `[b](${FINE})`);
    expect(await broken()).toEqual([]);
    expect(await links().countBroken()).toBe(0);
  });

  it('never shows an address from a hidden version', async () => {
    await breakSomething();
    await write('mill', 'Nothing.');
    const hiding = new D1HiddenVersions(env.DB);
    const page = await hiding.versionsOf('mill');
    const old = page.versions.find((v) => v.id !== page.currentRevisionId);
    const by = {
      actorId: (await signedIn('moderator')).id,
      reason: 'x',
      region: null,
      now: new Date(),
    };
    const outcome = await hiding.hide(page, [old?.id ?? ''], by, { targets: [], heldUntil: 0 });
    expect(outcome.status).toBe('changed');
    expect(await broken()).toEqual([]);
    await run(100 * CONFIRM_AFTER, null);
    expect(await addresses()).toEqual([]);
  });

  it('leaves out the page of a retired entry, which readers can’t open', async () => {
    const text = source({ title: 'Old Town', type: 'description' }, `[a](${GONE})`);
    const stored = await submitRevision(deps, revision('areas/old-town', text), { render: false });
    expect(stored.ok).toBe(true);
    await breakLink();
    expect(await broken()).toEqual([GONE]);
    await env.DB.prepare(
      "UPDATE vocabulary SET status = 'retired' WHERE kind = 'area' AND slug = 'old-town'",
    ).run();
    expect(await broken()).toEqual([]);
  });

  it('is not there if the site turned the checks off', async () => {
    await breakSomething();
    const visitor = await signedIn();
    const handler = createWorker({ ...testConfig, checkExternalLinks: false });
    expect((await get(LIST, { visitor, handler })).status).toBe(404);
    const menu = await (await get('/admin', { visitor, handler })).text();
    expect(menu).toContain('Review queue');
    expect(menu).not.toContain(LIST);
    const look = (checkExternalLinks: boolean) =>
      lookOf({ ...testConfig, checkExternalLinks }, { stylesheets: [] });
    expect(look(false)).toBe(look(true));
  });
});

describe('“This link works”', () => {
  const logs = async () =>
    (
      await env.DB.prepare(
        "SELECT actor_id, target, detail FROM audit_log WHERE action = 'link.works'",
      ).all()
    ).results;

  it('takes the link off the list until it fails again later, and goes to the audit log', async () => {
    await write('mill', `[a](${GONE})`);
    await breakLink();
    const visitor = await signedIn();
    const { id } = await rowOf(GONE);
    const before = Date.now();
    const response = await postForm(LIST, { works: id }, { visitor });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(LIST);
    expect(await broken()).toEqual([]);
    expect(await logs()).toEqual([
      { actor_id: visitor.id, target: id, detail: '{"pages":["mill"]}' },
    ]);
    const { next_check_at } = await rowOf(GONE);
    expect(next_check_at).toBeGreaterThanOrEqual(before + CHECK_AFTER_DISMISSAL);

    await breakLink(undefined, next_check_at - START);
    expect(await broken()).toEqual([GONE]);
  });

  it('does nothing the second time, or for a link that is not in the list', async () => {
    await write('mill', `[a](${GONE}) [b](${FINE})`);
    await breakLink();
    const visitor = await signedIn();
    const { id } = await rowOf(GONE);
    for (const works of [id, id, (await rowOf(FINE)).id, 'nothing', ''])
      expect((await postForm(LIST, { works }, { visitor })).status).toBe(303);
    expect(await logs()).toHaveLength(1);
  });

  it('wins over a check that runs at the same moment', async () => {
    await write('mill', `[a](${GONE})`);
    const last = await breakLink();
    const actor = await signedIn();
    const at = last + RECHECK_BROKEN_AFTER;
    const network = fakeNetwork({ [GONE]: 404 });
    const pause = pauseAfter(network, 'addressesOf');
    const job = run(at, network);
    await pause.reachedBy(job);
    const by = { actorId: actor.id, region: null, now: new Date(START + at), newId: () => 'log-1' };
    expect(await links().dismiss((await rowOf(GONE)).id, by)).toBe('done');
    pause.resume();
    await job;
    expect(await rowOf(GONE)).toMatchObject({ failures: 0 });
  });

  it('needs the token of the session, and a role that is still there', async () => {
    await write('mill', `[a](${GONE})`);
    await breakLink();
    const visitor = await signedIn();
    const { id } = await rowOf(GONE);
    const stale = await postForm(LIST, { works: id, csrf: 'old' }, { visitor });
    expect(stale.status).toBe(403);
    expect(await stale.text()).toContain('nothing happened');
    expect((await postForm(LIST, { works: id })).headers.get('location')).toContain('/login');
    const elsewhere = { visitor, originHeader: 'https://evil.example' };
    expect((await postForm(LIST, { works: id }, elsewhere)).status).toBe(403);
    expect(await broken()).toEqual([GONE]);

    const by = { actorId: visitor.id, region: null, now: new Date(), newId: () => 'log-1' };
    for (const change of ["status = 'suspended'", "status = 'active', trust_level = 'new'"]) {
      await env.DB.prepare(`UPDATE users SET ${change} WHERE id = ?`).bind(visitor.id).run();
      expect(await links().dismiss(id, by), change).toBe('not-reviewer');
    }
    expect(await broken()).toEqual([GONE]);
    expect(await logs()).toEqual([]);
  });
});
