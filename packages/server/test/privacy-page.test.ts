import { createExecutionContext, createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { testConfig } from '@local-gazetteer/core/testing';
import type { MockInstance } from 'vitest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createWorker, D1PageRepository, REBUILD_CRON, submitRevision } from '../src/index.js';
import { admin, makeDeps, revision, source } from './helpers.js';
import { get, signedIn } from './http.js';

// A link in the footer of every page that leads nowhere must not go unnoticed (decision 0038).

const config = { ...testConfig, site: { ...testConfig.site, privacyPage: { slug: 'privacy' } } };
const withPage = createWorker(config);
const WARNING = 'site.privacyPage names the page "privacy", which does not exist';
const NOTICE = 'that page doesn’t exist yet';

let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const warnings = () => warn.mock.calls.filter((call) => String(call[0]).includes(WARNING)).length;

async function runJob(handler = withPage, cron = '17 * * * *') {
  if (!handler.scheduled) throw new Error('no scheduled handler');
  const controller = createScheduledController({ cron });
  await handler.scheduled(controller, env as never, createExecutionContext());
}

const write = (author: Parameters<typeof revision>[2] = {}) =>
  submitRevision(
    makeDeps({ config, newId: () => crypto.randomUUID() }),
    revision('privacy', source({ title: 'Privacy', type: 'topic' }, 'Text'), author),
  );

const updatePage = async (handler = withPage) => {
  const visitor = await signedIn('admin', { id: crypto.randomUUID() });
  return (await get('/admin/update-pages', { visitor, handler })).text();
};

it('is in the log and on the page for admins until someone writes the page', async () => {
  await runJob();
  expect(warnings()).toBe(1);
  expect(await updatePage()).toContain(NOTICE);
  // The job that runs every minute says nothing.
  await runJob(withPage, REBUILD_CRON);
  expect(warnings()).toBe(1);

  const { id } = await signedIn('new');
  const waiting = await write({
    author: { ...admin, id, trustLevel: 'new' },
  });
  expect(waiting).toMatchObject({ ok: true, status: 'pending' });
  await runJob();
  expect(warnings()).toBe(2);

  expect(await write()).toMatchObject({ ok: true, status: 'published' });
  await runJob();
  expect(warnings()).toBe(2);
  expect(await updatePage()).not.toContain(NOTICE);
});

it('says nothing on a site without the setting', async () => {
  const without = createWorker(testConfig);
  await runJob(without);
  expect(warnings()).toBe(0);
  expect(await updatePage(without)).not.toContain(NOTICE);
});

it('does not stop the job if the database does not answer', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(D1PageRepository.prototype, 'getPage').mockRejectedValue(new Error('no answer'));
  await runJob();
  expect(error).toHaveBeenCalledWith('looking for the privacy page failed', expect.any(Error));
});
