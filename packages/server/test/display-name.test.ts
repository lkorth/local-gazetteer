import { env } from 'cloudflare:workers';
import { RATE_LIMITS } from '@local-gazetteer/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../src/accounts.js';
import { changeDisplayName } from '../src/display-name.js';
import type { PublishDeps } from '../src/index.js';
import { D1VocabularyRepository, R2HtmlStore, submitRevision } from '../src/index.js';
import { D1RateLimiter } from '../src/rate-limiter.js';
import { makeDeps, pauseAfter, queueRows, revision, source, waitingKeys } from './helpers.js';
import type { Visitor } from './http.js';
import { get, postForm, signedIn } from './http.js';

const PATH = '/account/name';
const LISTS = ['html/index.html', 'html/recent.html'];

let dot: Visitor;
beforeEach(async () => {
  dot = await signedIn('trusted', { id: 'u-dot', name: 'Dot' });
});
afterEach(() => vi.restoreAllMocks());

const rename = (name: string, extra: Record<string, string> = {}, visitor: Visitor | null = dot) =>
  postForm(PATH, { display_name: name, ...extra }, { visitor });

const nameOf = (id: string) =>
  env.DB.prepare('SELECT display_name FROM users WHERE id = ?').bind(id).first('display_name');
const siteVersion = () => env.DB.prepare('SELECT version FROM site_version').first('version');
const slotsUsed = () =>
  env.DB.prepare("SELECT count FROM rate_limits WHERE key = 'name:u-dot'").first('count');
const stored = async (key: string) => (await new R2HtmlStore(env.CONTENT).get(key))?.html;

async function auditRows() {
  const { results } = await env.DB.prepare(
    'SELECT actor_id, action, target, detail FROM audit_log ORDER BY rowid',
  ).all<{ detail: string }>();
  return results.map((r) => ({ ...r, detail: JSON.parse(r.detail) as unknown }));
}
const changed = (before: string, after: string) => ({
  actor_id: 'u-dot',
  action: 'account.name',
  target: 'u-dot',
  detail: { displayName: [before, after] },
});

/** Dependencies of one request. Each has its own ids, as two Workers have. */
const request = (overrides: Partial<PublishDeps> = {}) =>
  makeDeps({ newId: () => crypto.randomUUID(), ...overrides });

const publish = (slug: string, deps = request()) =>
  submitRevision(
    deps,
    revision(slug, source({ title: slug, type: 'topic' }), {
      author: { id: 'u-dot', trustLevel: 'trusted', status: 'active', publishedEditCount: 0 },
    }),
  );

/** The change itself, as a request that signed in with the cookie of `dot` makes it. */
async function change(name: string, deps = request()) {
  const token = dot.cookie.split('=')[1] ?? '';
  const account = {
    id: 'u-dot',
    displayName: '',
    trustLevel: 'trusted',
    status: 'active',
  } as const;
  return changeDisplayName(env.DB, deps, { account, idHash: await sha256Hex(token) }, name, null);
}

/** Expects that a request did nothing at all. */
async function expectNoChange(work: () => Promise<unknown>) {
  const version = await siteVersion();
  const put = vi.spyOn(R2HtmlStore.prototype, 'put');
  await work();
  expect(put).not.toHaveBeenCalled();
  put.mockRestore();
  expect(await nameOf('u-dot')).toBe('Dot');
  expect(await auditRows()).toEqual([]);
  expect(await waitingKeys()).toEqual([]);
  expect(await siteVersion()).toBe(version);
  expect((await slotsUsed()) ?? 0).toBe(0);
}

describe('a new display name', () => {
  it('shows on the home page and in the recent changes, also for old edits', async () => {
    await publish('oak');
    const page = await stored('html/oak.html');
    for (const key of LISTS) expect(await stored(key)).toContain('>Dot<');
    const put = vi.spyOn(R2HtmlStore.prototype, 'put');
    const response = await rename('  Dorothy ');
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/account');
    for (const key of LISTS) {
      expect(await stored(key)).toContain('>Dorothy<');
      expect(await stored(key)).not.toContain('>Dot<');
    }
    // No other page is rendered.
    expect(put.mock.calls.map(([key]) => key).sort()).toEqual(LISTS);
    expect(await stored('html/oak.html')).toBe(page);
    expect(await waitingKeys()).toEqual([]);
    expect(await (await get('/account', { visitor: dot })).text()).toContain(
      '<dd class="editor-links">Dorothy <a',
    );
    expect(await (await get('/edit/oak/history')).text()).toContain('>Dorothy<');
  });

  it('is in the audit log with the old one, and admins see both on the page of the account', async () => {
    await rename('Dorothy');
    await rename('Dot L.');
    expect(await auditRows()).toEqual([changed('Dot', 'Dorothy'), changed('Dorothy', 'Dot L.')]);
    const root = await signedIn('admin');
    const page = await (await get('/admin/accounts/u-dot', { visitor: root })).text();
    expect(page).toContain('changed their display name from “Dot” to “Dorothy”.');
    expect(page).toContain('changed their display name from “Dorothy” to “Dot L.”.');
    expect(page).toContain('No changes yet.');
    // Everyone can change a name, so names would push the changes of roles off this list.
    const all = await (await get('/admin/accounts', { visitor: root })).text();
    expect(all).not.toContain('changed their display name');
  });

  it('never pushes out what an admin did, however often the name changes', async () => {
    const add = (id: string, action: string, detail: unknown, minute: number) =>
      env.DB.prepare(
        `INSERT INTO audit_log (id, action, target, actor_id, created_at, detail)
         VALUES (?, ?, 'u-dot', 'u-dot', ?, ?)`,
      ).bind(id, action, new Date(minute * 60_000).toISOString(), JSON.stringify(detail));
    await env.DB.batch([
      add('role', 'account.role', { trustLevel: ['new', 'trusted'], reason: 'Helps a lot' }, 0),
      ...Array.from({ length: 120 }, (_, i) =>
        add(`n-${i}`, 'account.name', { displayName: [`Name ${i}`, `Name ${i + 1}`] }, i + 1),
      ),
    ]);
    const root = await signedIn('admin');
    const page = await (await get('/admin/accounts/u-dot', { visitor: root })).text();
    expect(page).toContain('Helps a lot');
    expect(page).not.toContain('Older changes');
    expect(page).toContain('to “Name 120”.');
    expect(page).toContain('Older display names aren’t shown.');
  });

  it('changes nothing if it is the same one', async () => {
    await expectNoChange(async () => {
      const response = await rename(' Dot ');
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe('/account');
    });
  });

  it('never gets into an address, and its pages are only for the owner', async () => {
    expect((await get(PATH)).headers.get('location')).toBe('/login?next=%2Faccount%2Fname');
    const page = await get(PATH, { visitor: dot });
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(await page.text()).toMatch(/<form [^>]*method="post" action="\/account\/name">/);
  });
});

describe('a name that is not saved', () => {
  it.each([
    ['too short', 'X', 422, /must be 2 to 40 characters/],
    ['too long', 'x'.repeat(41), 422, /must be 2 to 40 characters/],
    ['invisible', 'Do\u200bt', 422, /can’t contain invisible characters/],
  ])('comes back as it was typed if it is %s', async (_, typed, status, problem) => {
    await expectNoChange(async () => {
      const response = await rename(typed);
      expect(response.status).toBe(status);
      const html = await response.text();
      expect(html).toContain(`value="${typed}"`);
      expect(html).toMatch(problem);
    });
  });

  it('comes back after a wrong CSRF token, and can then be saved', async () => {
    await expectNoChange(async () => {
      const response = await rename('Dorothy', { csrf: 'old' });
      expect(response.status).toBe(403);
      const html = await response.text();
      expect(html).toContain('value="Dorothy"');
      expect(html).toContain('Your session changed while this page was open');
      expect(html).toContain(`name="csrf" value="${dot.csrf}"`);
    });
  });

  it('is named to someone who is signed out', async () => {
    await expectNoChange(async () => {
      const response = await rename('Dorothy <3', {}, null);
      expect(response.status).toBe(401);
      expect(await response.text()).toContain('wasn’t changed to “Dorothy &lt;3”.');
    });
  });

  it('is refused from another site', async () => {
    await expectNoChange(async () => {
      const options = { visitor: dot, originHeader: 'https://evil.example' };
      expect((await postForm(PATH, { display_name: 'Dorothy' }, options)).status).toBe(403);
    });
  });

  it('stays if the session is over, also while its row is still there', async () => {
    await env.DB.prepare(
      "UPDATE sessions SET expires_at = '2020-01-01T00:00:00.000Z' WHERE user_id = 'u-dot'",
    ).run();
    await expectNoChange(async () => {
      expect(await change('Dorothy')).toEqual({ status: 'signed-out' });
    });
  });

  it('takes no slot of the limit if the vocabulary cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(D1VocabularyRepository.prototype, 'load').mockRejectedValueOnce(new Error('D1'));
    await expectNoChange(async () => {
      expect((await rename('Dorothy')).status).toBe(500);
    });
    expect((await rename('Dorothy')).status).toBe(303);
  });

  it('stays if the session ends just before the change', async () => {
    const deps = request();
    const point = pauseAfter(deps.repo, 'siteVersion');
    const work = change('Dorothy', deps);
    await point.reachedBy(work);
    await env.DB.prepare("UPDATE users SET status = 'suspended' WHERE id = 'u-dot'").run();
    await expectNoChange(async () => {
      point.resume();
      expect(await work).toEqual({ status: 'signed-out' });
    });
  });
});

describe('the limit of new names', () => {
  const { requests } = RATE_LIMITS.nameChange;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-01T18:30:00.000Z') });
  });
  afterEach(() => void vi.useRealTimers());

  it('refuses another one that day, keeps the text and says when to try again', async () => {
    for (let i = 1; i <= requests; i++) expect((await rename(`Name ${i}`)).status).toBe(303);
    const refused = await rename('One more');
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe(String(5.5 * 3600));
    const html = await refused.text();
    expect(html).toContain('value="One more"');
    expect(html).toContain('Try again in 6 hours');
    expect(await nameOf('u-dot')).toBe(`Name ${requests}`);
    expect(await auditRows()).toHaveLength(requests);

    // The name that the account has takes no slot, and other accounts have their own.
    expect((await rename(`Name ${requests}`)).status).toBe(303);
    const ron = await signedIn('new', { id: 'u-ron' });
    expect((await rename('Ronald', {}, ron)).status).toBe(303);
    vi.setSystemTime(new Date('2026-06-02T00:00:00.000Z'));
    expect((await rename('One more')).status).toBe(303);
  });

  it('refuses every new name while nobody can count them', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(D1RateLimiter.prototype, 'take').mockRejectedValue(new Error('D1 is down'));
    const response = await rename('Dorothy');
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('value="Dorothy"');
    expect(await nameOf('u-dot')).toBe('Dot');
  });
});

describe('a new name at the same moment as', () => {
  it('another one: the later one wins, and the log has both steps', async () => {
    await publish('oak');
    const slow = request();
    const read = pauseAfter(slow.repo, 'siteVersion');
    const first = change('Dorothy', slow);
    await read.reachedBy(first);
    expect(await change('Dot L.')).toEqual({ status: 'changed', waiting: [] });
    read.resume();
    expect(await first).toEqual({ status: 'changed', waiting: [] });
    expect(await nameOf('u-dot')).toBe('Dorothy');
    expect(await auditRows()).toEqual([changed('Dot', 'Dot L.'), changed('Dot L.', 'Dorothy')]);
    for (const key of LISTS) expect(await stored(key)).toContain('>Dorothy<');
  });

  it('the same one: it is stored once', async () => {
    const slow = request();
    const read = pauseAfter(slow.repo, 'siteVersion');
    const first = change('Dorothy', slow);
    await read.reachedBy(first);
    await change('Dorothy');
    read.resume();
    expect(await first).toEqual({ status: 'unchanged' });
    expect(await auditRows()).toEqual([changed('Dot', 'Dorothy')]);
  });

  it('a publish that read the old name: no list keeps it', async () => {
    const slow = request();
    const point = pauseAfter(slow.repo, 'recentChanges');
    const publishing = publish('oak', slow);
    await point.reachedBy(publishing);
    expect(await change('Dorothy')).toEqual({ status: 'changed', waiting: [] });
    point.resume();
    expect((await publishing).ok).toBe(true);
    for (const key of LISTS) {
      expect(await stored(key)).toContain('>Dorothy<');
      expect(await stored(key)).not.toContain('>Dot<');
    }
  });

  it('a publish that goes live first: the lists have the edit and the new name', async () => {
    const slow = request();
    const point = pauseAfter(slow.repo, 'siteVersion');
    const renaming = change('Dorothy', slow);
    await point.reachedBy(renaming);
    await publish('oak');
    point.resume();
    expect(await renaming).toEqual({ status: 'changed', waiting: [] });
    for (const key of LISTS) {
      expect(await stored(key)).toContain('oak');
      expect(await stored(key)).toContain('>Dorothy<');
    }
  });

  it('changes that never end: it gives up, and stores nothing', async () => {
    const deps = request();
    const read = deps.repo.siteVersion.bind(deps.repo);
    // As if the site changed after every look.
    deps.repo.siteVersion = async () => (await read()) - 1;
    expect(await change('Dorothy', deps)).toEqual({ status: 'busy' });
    expect(await nameOf('u-dot')).toBe('Dot');
    expect(await auditRows()).toEqual([]);
  });
});

describe('a failure after the name is stored', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('while rendering leaves the pages in the queue, and says so', async () => {
    await publish('oak');
    const put = vi.spyOn(R2HtmlStore.prototype, 'put').mockRejectedValue(new Error('R2 is down'));
    const response = await rename('Dorothy');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Some pages still show the old name');
    expect(await nameOf('u-dot')).toBe('Dorothy');
    expect(await waitingKeys()).toEqual(LISTS);
    // The next publish may take them at once.
    expect((await queueRows()).map((r) => r.retry_at)).toEqual([0, 0]);
    put.mockRestore();
    await publish('elm');
    expect(await waitingKeys()).toEqual([]);
    for (const key of LISTS) expect(await stored(key)).toContain('>Dorothy<');
  });

  it('before rendering leaves them there too', async () => {
    const deps = request({ loadVocabulary: () => Promise.reject(new Error('D1 is down')) });
    expect(await change('Dorothy', deps)).toEqual({ status: 'changed', waiting: LISTS });
    expect(await waitingKeys()).toEqual(LISTS);
  });
});

describe('the site version', () => {
  it('rises with a name, and with nothing else that is written to an account', async () => {
    const before = Number(await siteVersion());
    const run = (sql: string) => env.DB.prepare(sql).run();
    await signedIn('new', { id: 'u-ron' });
    await run("UPDATE users SET trust_level = 'moderator' WHERE id = 'u-ron'");
    await run("UPDATE users SET status = 'suspended', display_name = 'Dot' WHERE id = 'u-dot'");
    await run("UPDATE users SET passkey_handle = 'x' WHERE id = 'u-ron'");
    expect(await siteVersion()).toBe(before);
    await run("UPDATE users SET display_name = 'Dorothy' WHERE id = 'u-dot'");
    expect(await siteVersion()).toBe(before + 1);
  });
});
