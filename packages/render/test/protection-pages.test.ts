import { describe, expect, it } from 'vitest';
import type { AppContext, ProtectionView } from '../src/index.js';
import { renderProtectedPages, renderProtection, renderUnsavedProtection } from '../src/index.js';
import { ctx as readingCtx, moderation } from './fixtures.js';

const ctx: AppContext = {
  ...readingCtx,
  account: { displayName: 'Dot', canReview: true },
  csrfToken: 'token-1',
  moderation,
};
const change = {
  actorName: 'Dot <3',
  at: '2026-03-16T01:00:00.000Z',
  needsApproval: true,
  reason: 'The rules <for> everyone',
};
const protection = (extra: Partial<ProtectionView> = {}, needsApproval = false) =>
  renderProtection(ctx, {
    page: { slug: 'areas/old-town', title: 'Old <Town>', needsApproval, version: 'log-1' },
    pagePath: '/neighborhoods/old-town',
    changes: [],
    hasOlderChanges: false,
    ...extra,
  });

describe('the list of protected pages', () => {
  it('leads to the form of each page, with who protected it and why', () => {
    const out = renderProtectedPages(ctx, [
      { slug: 'areas/old-town', title: 'Old <Town>', change },
      { slug: 'mill', title: 'Mill', change: null },
    ]);
    expect(out).toContain('<a href="/admin/protected/areas/old-town">Old &lt;Town&gt;</a>');
    expect(out).toContain('The rules &lt;for&gt; everyone');
    expect(out).toContain('By Dot &lt;3, <time');
    expect(out).toContain('<a href="/admin/protected/mill">Mill</a>');
  });

  it('says how to add a page, also when it is empty', () => {
    const out = renderProtectedPages(ctx, []);
    expect(out).toContain('open its history and choose “Protection”');
    expect(out).toContain('class="empty"');
  });
});

describe('the protection of a page', () => {
  it('offers the opposite of what the page has', () => {
    expect(protection()).toContain('name="needs_approval" value="true"');
    expect(protection()).toContain('>Protect this page</button>');
    expect(protection({}, true)).toContain('name="needs_approval" value="false"');
    expect(protection({}, true)).toContain('>Stop protecting this page</button>');
    expect(protection()).toContain('action="/admin/protected/areas/old-town"');
    expect(protection()).toContain('name="version" value="log-1"');
    expect(protection()).toContain('<a href="/neighborhoods/old-town">View the page</a>');
  });

  it('lists the past changes', () => {
    const out = protection({ changes: [change, { ...change, needsApproval: false }] }, true);
    expect(out).toContain('Dot &lt;3 protected the page.');
    expect(out).toContain('Dot &lt;3 stopped protecting the page.');
    expect(out).not.toContain('Older changes');
    expect(protection({ hasOlderChanges: true })).toContain('Older changes are not shown.');
    expect(protection()).toContain('No changes yet.');
  });

  it('keeps the reason and the version that someone sent', () => {
    const out = protection({
      sent: { needsApproval: 'true', reason: 'A </textarea>', version: 'old', errors: ['no'] },
    });
    expect(out).toContain('\nA &lt;/textarea&gt;</textarea>');
    expect(out).toContain('name="version" value="old"');
  });

  it('shows a signed-out moderator only what the form held', () => {
    for (const [needsApproval, value] of [
      ['true', 'true'],
      ['false', 'false'],
      ['"><b>', 'false'],
    ]) {
      const out = renderUnsavedProtection(
        { ...ctx, account: null, csrfToken: null, moderation: undefined as never },
        {
          ...{ slug: 'mill', needsApproval: needsApproval ?? '', version: 'v' },
          ...{ reason: 'Because', errors: ['you are signed out'] },
        },
      );
      expect(out).toContain(`name="needs_approval" value="${value}"`);
      expect(out).toContain('\nBecause</textarea>');
      expect(out).not.toContain('Past changes');
    }
  });
});
