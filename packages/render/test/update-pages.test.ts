import { describe, expect, it } from 'vitest';
import type { AppContext, SiteUpdate } from '../src/index.js';
import { renderUpdatePages } from '../src/index.js';
import { ctx as readingCtx, siteUpdate } from './fixtures.js';

const ctx: AppContext = {
  ...readingCtx,
  account: { displayName: 'Dot', canReview: true },
  csrfToken: 'token-1',
};
const done: SiteUpdate = {
  ...siteUpdate,
  isRunning: false,
  left: 0,
  finishedAt: '2026-06-01T12:05:00.000Z',
};
const show = (update: SiteUpdate | null, waiting = 0) =>
  renderUpdatePages(ctx, { update, waiting });

describe('the page that updates all pages', () => {
  it('starts the first update', () => {
    const out = show(null);
    expect(out).toContain('name="csrf" value="token-1"');
    expect(out).toContain('name="run" value=""');
    expect(out).toContain('>Update all pages</button>');
    expect(out).not.toContain('Last update');
  });

  it('shows how far an update is, and offers only to start it again', () => {
    expect(show({ ...siteUpdate, total: 0, left: 0 })).toContain('The update has started.');
    const out = show(siteUpdate);
    expect(out).toContain('300 of 1,200 pages done.');
    expect(out).toContain('Started by Dot <time datetime="2026-06-01T12:00:00.000Z"');
    expect(out).toContain('name="run" value="audit-1"');
    expect(out).toContain('>Start again from the beginning</button>');
    expect(out).not.toContain('>Update all pages</button>');
    expect(show({ ...siteUpdate, left: 0 })).toContain('All 1,200 pages are done.');
    expect(show({ ...siteUpdate, isOutdated: true })).toContain('so start it again');
  });

  it('shows the last update and what still waits', () => {
    expect(show(done)).toContain('with 1,200 pages.');
    expect(show(done)).toContain('Every page is up to date.');
    expect(show(done, 1)).toContain('One page is still waiting for an update.');
    expect(show(done, 1500)).toContain('1,500 pages are still waiting for an update.');
  });

  it('does not say that every page is up to date after a change of the design', () => {
    const out = show({ ...done, isOutdated: true });
    expect(out).toContain('have changed since the last update');
    expect(out).not.toContain('Every page is up to date');
  });

  it('works without the row of the audit log, and escapes the name', () => {
    expect(show({ ...done, startedAt: null, startedBy: null })).not.toContain('Started');
    expect(show({ ...done, startedBy: null })).toContain('Started <time');
    expect(show({ ...done, startedBy: '<b>' })).toContain('Started by &lt;b&gt;');
  });

  it('says that the privacy page is missing, with a way to write it', () => {
    const site = { ...ctx.config.site, privacyPage: { slug: 'your-data', label: 'You & us' } };
    const withPage = { ...ctx, config: { ...ctx.config, site } };
    const view = { update: done, waiting: 0 };
    expect(renderUpdatePages(withPage, { ...view, lacksPrivacyPage: true })).toContain(
      'Every page links to “You &amp; us” at <code>/your-data</code>, but that page doesn’t exist yet. <a href="/edit/your-data">Write the page “You &amp; us”</a>',
    );
    expect(renderUpdatePages(withPage, view)).not.toContain('doesn’t exist yet');
  });

  it('names a page that nobody can open', () => {
    const out = renderUpdatePages(ctx, { update: null, waiting: 0, unreachable: ['questions'] });
    expect(out).toContain('Please fix this problem:');
    expect(out).toContain('Nobody can open the page “questions” anymore');
  });
});
