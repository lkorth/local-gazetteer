import type { GazetteerConfig, ReportTarget } from '@local-gazetteer/core';
import { RATE_LIMITS, reportPath } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  D1HiddenVersions,
  D1Reports,
  answerQuestion,
  askQuestion,
  createWorker,
  rebuildAll,
  submitRevision,
} from '../src/index.js';
import { ORIGIN, admin, makeDeps, revision, source } from './helpers.js';
import type { RequestOptions, Visitor } from './http.js';
import { call, get, postForm, signedIn } from './http.js';
import { uploaded } from './photo-helpers.js';

// Reports from readers (decision 0041).

afterEach(() => vi.restoreAllMocks());

const CLIENT = '192.0.2.77';
const TEXT = 'The phone number of a neighbor is in the second paragraph.';
const FORM = { page: 'elm-park', reason: 'private', text: TEXT, website: '' };
const PARK: ReportTarget = { kind: 'page', target: 'elm-park' };

const deps = () => makeDeps({ newId: () => crypto.randomUUID(), now: () => new Date() });

async function publish(slug = 'elm-park', body = 'A park.', author = admin): Promise<string> {
  const text = source({ title: 'Elm Park', type: 'topic' }, body);
  const result = await submitRevision(deps(), revision(slug, text, { author }));
  if (!result.ok) throw new Error(result.errors.join('; '));
  return result.revisionId;
}

const send = (fields: Record<string, string> = {}, options: RequestOptions = {}) =>
  postForm('/report', { ...FORM, ...fields }, { client: CLIENT, ...options });

interface Row {
  id: string;
  kind: string;
  target: string;
  reason: string;
  text: string;
  reporter_id: string | null;
  created_at: string;
  closed_at: string | null;
}
const rows = async () =>
  (await env.DB.prepare('SELECT * FROM reports ORDER BY rowid').all<Row>()).results;
const logged = async () =>
  (
    await env.DB.prepare(
      "SELECT action, target, actor_id, detail FROM audit_log WHERE action LIKE 'report.%' ORDER BY rowid",
    ).all<{ action: string; target: string; actor_id: string; detail: string }>()
  ).results;

const site = (
  moderation: Partial<GazetteerConfig['moderation']>,
  contactEmail?: string,
): ReturnType<typeof createWorker> =>
  createWorker({
    ...testConfig,
    site: { ...testConfig.site, ...(contactEmail && { contactEmail }) },
    moderation: { ...testConfig.moderation, ...moderation },
  });

const html = async (path: string, options: RequestOptions = {}) =>
  (await get(path, options)).text();

/** Stores a report that the site took at some time. */
async function reported(text = TEXT, about = PARK): Promise<string> {
  const id = crypto.randomUUID();
  await new D1Reports(env.DB).add(
    { ...about, reason: 'private', text, reporterId: null },
    { id, now: new Date() },
  );
  return id;
}

const close = (
  visitor: Visitor | null,
  report: string,
  action = 'fixed',
  csrf = visitor?.csrf ?? '',
) => postForm('/admin/reports', { csrf, report, action }, { visitor });

describe('sending a report', () => {
  it('needs no account, and stores nothing about who sent it', async () => {
    await publish();
    const form = await get(reportPath(PARK));
    expect(form.status).toBe(200);
    expect(form.headers.get('cache-control')).toBe('no-store');
    expect(form.headers.get('referrer-policy')).toBe('same-origin');
    expect(await form.text()).toContain('<meta name="robots" content="noindex">');

    const response = await send();
    // A reload of the page after it, or the way back to it, sends nothing again.
    expect(response.status).toBe(303);
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(response.headers.get('location')).toBe('/report/sent?page=elm-park');
    expect(await response.text()).toBe('');
    const thanks = await get('/report/sent?page=elm-park');
    expect(thanks.status).toBe(200);
    expect(thanks.headers.get('cache-control')).toBe('no-store');
    const sent = await thanks.text();
    expect(sent).toContain('Thank you for your report');
    expect(sent).toContain('<a href="/elm-park">Back to the page</a>');
    expect(await rows()).toEqual([
      {
        id: expect.any(String) as string,
        kind: 'page',
        target: 'elm-park',
        reason: 'private',
        text: TEXT,
        reporter_id: null,
        created_at: expect.any(String) as string,
        closed_at: null,
      },
    ]);
    const { results } = await env.DB.prepare('SELECT key FROM rate_limits ORDER BY key').all();
    expect(results).toEqual([
      { key: expect.stringMatching(/^report-client:[0-9a-f]{64}$/) as string },
      { key: 'report-without-account' },
    ]);
    // Sending one is no decision, and no reader sees that there is one.
    expect(await logged()).toEqual([]);
    expect(await html('/elm-park')).not.toContain(TEXT);
  });

  it('has the name of someone who is signed in, also of a new account', async () => {
    await publish();
    const visitor = await signedIn('new');
    expect((await send({}, { visitor })).status).toBe(303);
    expect(await rows()).toMatchObject([{ reporter_id: visitor.id, text: TEXT }]);
  });

  it('works for a photo, a question and an old version, and not for one that readers can’t see', async () => {
    const first = await publish();
    await publish('elm-park', 'A green park.');
    const uploader = await signedIn('admin');
    const photo = await uploaded(uploader);
    const asked = await askQuestion(
      deps(),
      'elm-park',
      { text: 'Who?', type: 'missing', section: null },
      { ...admin, id: uploader.id },
    );
    if (asked.status !== 'stored') throw new Error(asked.status);
    const targets: ReportTarget[] = [
      { kind: 'photo', target: photo.id },
      { kind: 'question', target: asked.id },
      { kind: 'version', target: first },
    ];
    const form = { reason: FORM.reason, text: TEXT };
    const post = ({ kind, target }: ReportTarget) =>
      postForm('/report', { ...form, [kind]: target });
    for (const about of targets) {
      expect((await get(reportPath(about))).status, about.kind).toBe(200);
      expect((await post(about)).status, about.kind).toBe(303);
    }
    expect((await rows()).map(({ kind, target }) => ({ kind, target }))).toEqual(targets);

    await env.DB.batch([
      env.DB.prepare("UPDATE photos SET status = 'hidden' WHERE id = ?").bind(photo.id),
      env.DB.prepare("UPDATE questions SET status = 'hidden' WHERE id = ?").bind(asked.id),
    ]);
    const hiding = new D1HiddenVersions(env.DB);
    const by = { actorId: uploader.id, reason: 'x', region: null, now: new Date() };
    const page = await hiding.versionsOf('elm-park');
    await hiding.hide(page, [first], by, { targets: [], heldUntil: 0 });
    for (const about of targets) {
      expect((await get(reportPath(about))).status, about.kind).toBe(404);
      // Whoever had the form open gets the text back.
      const response = await post(about);
      expect(response.status, about.kind).toBe(404);
      const gone = await response.text();
      expect(gone).toContain('What you reported isn’t on this site anymore.');
      expect(gone).toContain('Your report wasn’t sent');
      expect(gone).toContain(TEXT);
      const thanks = await get(reportPath(about).replace('?', '/sent?'));
      expect(thanks.status, about.kind).toBe(200);
      expect(await thanks.text()).not.toContain('Back to');
    }
    for (const path of ['/report/sent', '/report/sent?page=admin'])
      expect(await html(path)).toContain('Thank you for your report');
    expect(await rows()).toHaveLength(3);
    for (const path of ['/report', '/report?page=no-such-page', '/report?page=admin'])
      expect((await get(path)).status, path).toBe(404);
    expect((await postForm('/report', form)).status).toBe(404);
  });

  it('shows a rejected edit only to those who can read it', async () => {
    await publish();
    const author = await signedIn('new');
    const standing = { ...admin, id: author.id, trustLevel: 'new' } as unknown as typeof admin;
    const id = await publish('elm-park', 'Spam.', standing);
    await env.DB.prepare("UPDATE revisions SET status = 'rejected' WHERE id = ?").bind(id).run();
    const path = reportPath({ kind: 'version', target: id });
    expect((await get(path)).status).toBe(404);
    expect((await get(path, { visitor: author })).status).toBe(200);
  });

  it('comes back filled in after every problem, and stores and counts nothing', async () => {
    await publish();
    const visitor = await signedIn('new');
    const long = 'x'.repeat(1001);
    const problems: [Record<string, string>, RequestOptions, number, string][] = [
      [{ reason: '' }, {}, 422, 'Choose what the problem is.'],
      [{ text: '  ' }, {}, 422, 'Say what’s wrong and where it is.'],
      [{ text: long }, {}, 422, 'Your report is too long.'],
      [{ website: 'https://ads.example' }, {}, 422, 'filled in a hidden field'],
      [{ csrf: 'old' }, { visitor }, 403, 'You signed in or out'],
      // The form said that the moderators see the name.
      [{ csrf: 'old' }, {}, 401, 'You’re signed out now.'],
    ];
    for (const [fields, options, status, words] of problems) {
      const response = await send(fields, options);
      expect(response.status, words).toBe(status);
      const page = await response.text();
      expect(page).toContain(words);
      expect(page).toContain('name="page" value="elm-park"');
      if (fields.reason !== '') expect(page).toMatch(/value="private" required checked/);
      if (fields.text !== '  ') expect(page).toContain(fields.text ?? TEXT);
      expect(page).not.toContain('ads.example');
      expect(page).toContain(`name="csrf" value="${options.visitor?.csrf ?? ''}"`);
    }
    expect(await rows()).toEqual([]);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM rate_limits').first('n')).toBe(0);
  });

  it('refuses a form from another site', async () => {
    await publish();
    expect((await send({}, { originHeader: 'https://evil.example' })).status).toBe(403);
    expect(await rows()).toEqual([]);
  });

  it('stores one report for a form that was sent twice, even at the same moment', async () => {
    await publish();
    await Promise.all([send(), send()]);
    expect((await send()).status).toBe(303);
    expect(await rows()).toHaveLength(1);
    // Only the one that was stored counts.
    const counts = async () =>
      (
        await env.DB.prepare('SELECT count FROM rate_limits ORDER BY count').all<{
          count: number;
        }>()
      ).results.map(({ count }) => count);
    expect(await counts()).toEqual([1, 1]);
    await send({ text: 'Something else.' });
    await send({ reason: 'spam' });
    expect(await rows()).toHaveLength(3);
    expect(await counts()).toEqual([3, 3]);

    const visitor = await signedIn('trusted');
    await send({ text: 'Signed in.' }, { visitor });
    await send({ text: 'Signed in.' }, { visitor });
    expect(await counts()).toEqual([1, 3, 3]);
  });

  it('stores nothing for an account that was suspended while the form was on its way', async () => {
    await publish();
    const visitor = await signedIn('trusted');
    const real = Reflect.get(D1Reports.prototype, 'add') as D1Reports['add'];
    vi.spyOn(D1Reports.prototype, 'add').mockImplementation(async function (
      this: D1Reports,
      ...args
    ) {
      await env.DB.prepare("UPDATE users SET status = 'suspended' WHERE id = ?")
        .bind(visitor.id)
        .run();
      return real.apply(this, args);
    });
    const response = await send({}, { visitor });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain(TEXT);
    expect(await rows()).toEqual([]);
  });

  it('keeps the form if the database fails, and the text is in no log', async () => {
    await publish();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const DB = {
      prepare(sql: string) {
        if (sql.includes('INSERT INTO reports')) throw new Error('D1 is down');
        return env.DB.prepare(sql);
      },
      batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
    } as unknown as D1Database;
    const headers = { accept: 'text/html', origin: ORIGIN };
    const request = new Request(`${ORIGIN}/report`, {
      method: 'POST',
      headers,
      body: new URLSearchParams(FORM),
    });
    const response = await call(request, { ...env, DB });
    expect(response.status).toBe(500);
    const page = await response.text();
    expect(page).toContain(`name="text" value="${TEXT}"`);
    expect(page).toContain('sending it again changes nothing');
    expect(page).not.toContain('nothing has changed');
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls.map((c) => c.map(String)))).not.toContain('neighbor');
  });
});

describe('moderation.reports', () => {
  it('can ask for an account', async () => {
    await publish();
    const handler = site({ reports: 'accounts' });
    const signIn = await get(reportPath(PARK), { handler });
    expect(signIn.status).toBe(303);
    expect(signIn.headers.get('location')).toBe('/login?next=%2Freport%3Fpage%3Delm-park');
    const refused = await send({}, { handler });
    expect(refused.status).toBe(401);
    expect(await refused.text()).toContain(TEXT);
    expect(await rows()).toEqual([]);
    const visitor = await signedIn('new');
    expect((await send({}, { handler, visitor })).status).toBe(303);
    expect(await rows()).toHaveLength(1);
  });

  it('can turn reports off, and the ones that are open stay in the queue', async () => {
    await publish();
    await reported();
    const handler = site({ reports: 'off' });
    const visitor = await signedIn('moderator');
    expect((await get(reportPath(PARK), { handler, visitor })).status).toBe(404);
    await send({}, { handler, visitor });
    expect(await rows()).toHaveLength(1);
    expect(await html('/admin/review', { handler, visitor })).toContain(TEXT);
  });
});

describe('the limits', () => {
  const { reportPerClient, reportWithoutAccount, reportNew, reportTrusted } = RATE_LIMITS;
  const handler = site({}, 'hello@anytown.example');
  const number = (i: number) => ({ text: `Number ${i}.` });

  it('stop one client, and nobody else', async () => {
    await publish();
    for (let i = 0; i < reportPerClient.requests; i++)
      expect((await send(number(i), { handler })).status).toBe(303);
    const response = await send({}, { handler });
    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    const page = await response.text();
    expect(page).toContain(
      'Your network has reached the daily limit for reports without an account.',
    );
    expect(page).toContain(
      'sign in from another tab or window to send it, or write to hello@anytown.example.',
    );
    expect(page).toContain(TEXT);
    expect((await send({}, { handler, client: '192.0.2.78' })).status).toBe(303);
    // What was refused doesn't count for everyone.
    expect(
      await env.DB.prepare(
        "SELECT count FROM rate_limits WHERE key = 'report-without-account'",
      ).first('count'),
    ).toBe(reportPerClient.requests + 1);
  });

  it('stop everyone without an account together, also at the same moment, and nobody with one', async () => {
    await publish();
    const { requests } = reportWithoutAccount;
    const answers = await Promise.all(
      Array.from({ length: requests + 5 }, (_, i) =>
        send(number(i), { client: `198.51.100.${i}` }),
      ),
    );
    expect(answers.filter(({ status }) => status === 303)).toHaveLength(requests);
    expect(await rows()).toHaveLength(requests);
    const refused = await send({}, { client: '203.0.113.9' });
    expect(refused.status).toBe(429);
    const page = await refused.text();
    expect(page).toContain('This site can’t take more reports without an account today.');
    expect(page).toContain(', or sign in from another tab or window to send it.');
    expect((await send({}, { visitor: await signedIn('new') })).status).toBe(303);
  });

  it.each([
    { level: 'new', requests: reportNew.requests },
    { level: 'trusted', requests: reportTrusted.requests },
  ] as const)('stop one $level account, and nobody else', async ({ level, requests }) => {
    await publish();
    const visitor = await signedIn(level);
    expect((await send({}, { visitor })).status).toBe(303);
    await env.DB.prepare('UPDATE rate_limits SET count = ? WHERE key = ?')
      .bind(requests, `report:${visitor.id}`)
      .run();
    const response = await send(number(1), { visitor });
    expect(response.status).toBe(429);
    expect(await response.text()).toContain(
      `You’ve reached your limit of ${requests} reports a day.`,
    );
    expect((await send(number(1))).status).toBe(303);
    expect(await rows()).toHaveLength(2);
  });

  it.each(['rate_limits', 'the secret'])(
    'refuse a report without an account if %s fails, and take one with an account',
    async (part) => {
      await publish();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const fail = () => Promise.reject(new Error('down'));
      const bindings =
        part === 'rate_limits'
          ? env
          : ({ ...env, CONTENT: { get: fail, put: fail } } as unknown as typeof env);
      if (part === 'rate_limits') await env.DB.exec('DROP TABLE rate_limits');
      const response = await send({}, { bindings });
      expect(response.status).toBe(503);
      expect(response.headers.has('retry-after')).toBe(false);
      const page = await response.text();
      expect(page).toContain('The site can’t take reports without an account right now.');
      expect(page).toContain(TEXT);
      expect(await rows()).toEqual([]);
      const visitor = await signedIn('new');
      expect((await send({}, { bindings, visitor })).status).toBe(303);
      expect(await rows()).toHaveLength(1);
    },
  );
});

describe('the queue', () => {
  it('shows reports to moderators and admins only, and counts them', async () => {
    await publish();
    await publish('oak');
    await reported('First.');
    await reported('On the oak.', { kind: 'page', target: 'oak' });
    await reported('Second.');
    for (const level of ['moderator', 'admin'] as const) {
      const visitor = await signedIn(level);
      const queue = await html('/admin/review', { visitor });
      expect(queue.match(/<li class="review-item">/g)).toHaveLength(2);
      expect(queue.indexOf('First.')).toBeLessThan(queue.indexOf('Second.'));
      expect(queue.indexOf('Second.')).toBeLessThan(queue.indexOf('On the oak.'));
      expect(await html('/admin', { visitor })).toContain('Review queue (3<');
      expect(await html('/account', { visitor })).toContain('3 reports are waiting for review.');
    }
    const trusted = await signedIn('trusted');
    const id = (await rows())[0]!.id;
    for (const path of ['/admin/review', '/admin', '/account'])
      expect(await html(path, { visitor: trusted }), path).not.toMatch(/First\.|reports?\b/i);
    expect((await get('/admin/reports', { visitor: trusted })).status).toBe(403);
    expect((await close(trusted, id)).status).toBe(403);
    expect((await get('/admin/reports')).status).toBe(303);
    expect((await close(null, id)).headers.get('location')).toBe('/login?next=%2Fadmin%2Freview');
    expect(await rows()).toHaveLength(3);
  });

  it('shows at most so many reports, the oldest things first', async () => {
    await publish();
    await reported('First.');
    await reported('On the oak.', { kind: 'page', target: 'oak' });
    await reported('Second.');
    const open = await new D1Reports(env.DB).open(2);
    expect(open.map(({ reports }) => reports.map(({ text }) => text))).toEqual([
      ['First.', 'Second.'],
    ]);
  });

  it('takes a closed report out, keeps its text with the decision, and opens it again', async () => {
    await publish();
    const reporter = await signedIn('new', { name: 'Shy Sam' });
    await send({}, { visitor: reporter });
    await reported('Spam.');
    const visitor = await signedIn('moderator');
    const [first, second] = await rows();
    const closed = await close(visitor, first!.id);
    expect(closed.status).toBe(303);
    expect(closed.headers.get('location')).toBe('/admin/review');
    await close(visitor, second!.id, 'dismissed');
    expect(await html('/admin/review', { visitor })).not.toMatch(/neighbor|Spam\./);
    expect(await html('/admin', { visitor })).toContain('>Review queue</a>');
    const list = await html('/admin/reports', { visitor });
    expect(list).toContain('<strong>It shows private details about someone</strong>');
    expect(list).toContain('<a href="/elm-park">Elm Park</a>');
    expect(list.indexOf('dismissed this report')).toBeLessThan(
      list.indexOf('closed this report as fixed'),
    );
    expect(list).toContain(TEXT);
    expect(list).toContain('Sent by Shy Sam');

    const reopened = await close(visitor, first!.id, 'reopen');
    expect(reopened.status).toBe(303);
    expect(reopened.headers.get('location')).toBe('/admin/review');
    expect(await html('/admin/review', { visitor })).toContain(TEXT);
    const after = await html('/admin/reports', { visitor });
    expect(after).toContain('reopened this report');
    expect(after).not.toContain(TEXT);
    const row = { target: 'elm-park', actor_id: visitor.id };
    const detail = (id: string) => JSON.stringify({ kind: 'page', reason: 'private', report: id });
    expect(await logged()).toEqual([
      { ...row, action: 'report.fixed', detail: detail(first!.id) },
      { ...row, action: 'report.dismissed', detail: detail(second!.id) },
      { ...row, action: 'report.reopened', detail: detail(first!.id) },
    ]);
    // The same words again are a new report once the first one is closed.
    await close(visitor, first!.id);
    await send({}, { visitor: reporter });
    expect(await rows()).toHaveLength(3);
  });

  it('deletes the text when someone closes a report 30 days later, and keeps the decision', async () => {
    await publish();
    const visitor = await signedIn('moderator');
    const ids = [await reported('One.'), await reported('Two.'), await reported('Three.')];
    const closeOn = (day: number, id: string) => {
      const now = new Date(Date.UTC(2027, 0, 1 + day));
      const by = { actorId: visitor.id, region: null, now };
      return new D1Reports(env.DB).decide(id, 'fixed', by);
    };
    const texts = async () => (await rows()).map(({ text }) => text);
    await closeOn(0, ids[0]!);
    await closeOn(29, ids[1]!);
    expect(await texts()).toEqual(['One.', 'Two.', 'Three.']);
    // A decision that fails deletes nothing either.
    expect(await closeOn(30, ids[1]!)).toBe('conflict');
    expect(await texts()).toHaveLength(3);
    expect(await closeOn(30, ids[2]!)).toBe('done');
    expect(await texts()).toEqual(['Two.', 'Three.']);

    const list = await html('/admin/reports', { visitor });
    expect(list.match(/closed this report as fixed/g)).toHaveLength(3);
    expect(list.match(/value="reopen"/g)).toHaveLength(2);
    expect((await close(visitor, ids[0]!, 'reopen')).status).toBe(409);
    expect(await logged()).toHaveLength(3);
  });

  it('leaves a report that arrived while a moderator was reading', async () => {
    await publish();
    const visitor = await signedIn('moderator');
    const seen = await reported('Seen.');
    await reported('Late.');
    expect((await close(visitor, seen)).status).toBe(303);
    expect(await rows()).toMatchObject([
      { text: 'Seen.', closed_at: expect.any(String) as string },
      { text: 'Late.', closed_at: null },
    ]);
  });

  it('closes one report and leaves the others about the same thing', async () => {
    await publish();
    await reported('One.');
    const two = await reported('Two.');
    const visitor = await signedIn('moderator');
    expect((await close(visitor, two)).status).toBe(303);
    const queue = await html('/admin/review', { visitor });
    expect(queue).toContain('One.');
    expect(queue).not.toContain('Two.');
  });

  it('lets only one of two moderators decide', async () => {
    await publish();
    const id = await reported();
    const visitors = [await signedIn('moderator'), await signedIn('admin')];
    const answers = await Promise.all([
      close(visitors[0]!, id),
      close(visitors[1]!, id, 'dismissed'),
    ]);
    expect(answers.map(({ status }) => status).sort()).toEqual([303, 409]);
    const loser = answers.find(({ status }) => status === 409)!;
    expect(await loser.text()).toContain('Your decision didn’t change anything');
    expect(await logged()).toHaveLength(1);
    expect((await close(visitors[1]!, '')).status).toBe(409);

    const again = await Promise.all(visitors.map((visitor) => close(visitor, id, 'reopen')));
    expect(again.map(({ status }) => status).sort()).toEqual([303, 409]);
    expect(await rows()).toMatchObject([{ closed_at: null }]);
    expect(await logged()).toHaveLength(2);
  });

  it('links the sender to their account for an admin, and never confuses names', async () => {
    await publish();
    const sender = await signedIn('new', { name: 'Someone without an account' });
    await send({}, { visitor: sender });
    await send({ text: 'Anonymous.' });
    const link = `<a href="/admin/accounts/${sender.id}">Someone without an account</a>`;
    const admins = await html('/admin/review', { visitor: await signedIn('admin') });
    expect(admins).toContain(`Sent by ${link}`);
    expect(admins).toContain('Sent without an account');
    const moderators = await html('/admin/review', { visitor: await signedIn('moderator') });
    expect(moderators).toContain('Sent by Someone without an account');
    expect(moderators).not.toContain('/admin/accounts');
  });

  it.each([
    { action: 'fixed', change: "trust_level = 'trusted'" },
    { action: 'fixed', change: "status = 'suspended'" },
    { action: 'reopen', change: "trust_level = 'trusted'" },
  ])('refuses "$action" after $change in the meantime', async ({ action, change }) => {
    await publish();
    const visitor = await signedIn('moderator');
    const id = await reported();
    if (action === 'reopen') await close(visitor, id);
    const before = [await rows(), await logged()];
    const real = Reflect.get(D1Reports.prototype, 'decide') as D1Reports['decide'];
    vi.spyOn(D1Reports.prototype, 'decide').mockImplementation(async function (
      this: D1Reports,
      ...args
    ) {
      await env.DB.prepare(`UPDATE users SET ${change} WHERE id = ?`).bind(visitor.id).run();
      return real.apply(this, args);
    });
    expect((await close(visitor, id, action)).status).toBe(403);
    expect([await rows(), await logged()]).toEqual(before);
  });

  it('changes nothing with an old form or an unknown decision', async () => {
    await publish();
    const visitor = await signedIn('moderator');
    const id = await reported();
    expect((await close(visitor, id, 'fixed', 'old')).headers.get('location')).toBe(
      '/admin/review',
    );
    expect((await close(visitor, id, 'burn')).status).toBe(404);
    expect(await rows()).toHaveLength(1);
  });
});

it('has an address of its own, and the docs say how to move a page that had it', async () => {
  const id = await publish('elm-park', 'See [[report]].');
  await publish('how-to-report');
  await env.DB.prepare(
    `INSERT INTO pages (slug, title, type, current_revision_id, created_at, updated_at)
     SELECT 'report', 'Report', 'topic', current_revision_id, created_at, updated_at
     FROM pages WHERE slug = 'elm-park'`,
  ).run();
  const asker = await signedIn('admin');
  const standing = { ...admin, id: asker.id };
  const question = { text: 'Who reads them?', type: 'missing', section: null } as const;
  const asked = await askQuestion(deps(), 'elm-park', question, standing);
  if (asked.status !== 'stored') throw new Error(asked.status);
  await answerQuestion(deps(), { id: asked.id, pageSlug: 'elm-park' }, 'Dot does.', standing);
  // Nobody can ask about the page anymore, so its question comes from before the update.
  const guard = () =>
    env.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE name = 'questions_keep_words'",
    ).first<string>('sql');
  const trigger = await guard();
  await env.DB.exec('DROP TRIGGER questions_keep_words');
  await env.DB.exec("UPDATE questions SET page_slug = 'report'");
  await env.DB.prepare(trigger!).run();
  await expect(rebuildAll(deps())).rejects.toThrow(
    'These pages use a slug that the engine or the area path reserves: report.',
  );

  const [guide = ''] = Object.values(
    import.meta.glob('../../../docs/deploying.md', {
      query: '?raw',
      import: 'default',
      eager: true,
    }),
  ) as string[];
  const section = guide.slice(guide.indexOf('### If the site already has a page named "report"'));
  const sql = /```sql\n(.*?)```/s.exec(section)?.[1] ?? '';
  for (const [statement] of sql.matchAll(/\s*(?:CREATE TRIGGER.*?END;|[^;]+;)/gs))
    await env.DB.prepare(statement).run();
  expect(await guard()).toBe(trigger);
  expect(await rebuildAll(deps())).toContain('html/elm-park.html');
  expect(await deps().repo.getRevision(id)).not.toBeNull();
  expect(await html('/how-to-report')).toContain('Who reads them?');
  expect(await html(`/questions/${asked.id}`)).toContain('Dot does.');
});
