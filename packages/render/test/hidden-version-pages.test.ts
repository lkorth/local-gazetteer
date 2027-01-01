import { describe, expect, it } from 'vitest';
import type { HideVersionView } from '../src/index.js';
import { renderHideVersion, renderVersionShown, renderVersionsHidden } from '../src/index.js';
import { ctx as readingCtx } from './fixtures.js';

const ctx = { ...readingCtx, account: null, csrfToken: 'token' };
const revision = {
  id: 'rev-2',
  slug: 'mill',
  parentRevisionId: 'rev-1',
  authorId: 'u1',
  authorName: 'Sam',
  summary: 'Added <names>',
  status: 'published',
  createdAt: '2026-03-16T01:00:00.000Z',
  publishedAt: '2026-03-16T01:00:00.000Z',
} as const;
const view: HideVersionView = {
  slug: 'mill',
  title: 'Mill',
  pagePath: '/mill',
  revision,
  isCurrent: false,
  offered: [{ ...revision, isTicked: true }],
  alreadyHidden: [],
  linesOnPage: { kind: 'lines', lines: [] },
  state: 'abc',
  changes: [],
};
const lines = (count: number) => ({
  kind: 'lines' as const,
  lines: Array.from({ length: count }, (_, i) => `Line <${i}>`),
});

describe('the page that hides versions', () => {
  it('has a form with everything that the server compares', () => {
    const out = renderHideVersion(ctx, view);
    expect(out).toContain('<h1>Hide this version</h1>');
    expect(out).toContain('name="state" value="abc"');
    expect(out).toContain('name="listed" value="rev-2"');
    expect(out).toContain('name="version" value="rev-2" checked>');
    expect(out).toContain('Added &lt;names&gt;');
    expect(out).toContain('Don’t repeat the details that you’re hiding.');
    expect(out).toContain('>Hide this version</button>');
    expect(out).not.toContain('is rejected when you hide it');
  });

  it('says what the page still has, and folds a long list', () => {
    expect(renderHideVersion(ctx, view)).toContain('None of the lines that this version added');
    const few = renderHideVersion(ctx, { ...view, linesOnPage: lines(1) });
    expect(few).toContain('The page still has a line from this version');
    expect(few).toContain('<li>Line &lt;0&gt;</li>');
    expect(few).not.toContain('<details>');
    const many = renderHideVersion(ctx, { ...view, linesOnPage: lines(11) });
    expect(many).toContain('The page still has 11 lines from this version');
    expect(many).toContain('<details>');
    expect(renderHideVersion(ctx, { ...view, linesOnPage: { kind: 'unknown' } })).toContain(
      'The site can’t check here',
    );
    expect(renderHideVersion(ctx, { ...view, linesOnPage: { kind: 'never-live' } })).not.toContain(
      'Hiding a version doesn’t change the page',
    );
  });

  it('warns that an edit in the queue is rejected', () => {
    const waiting = { ...revision, id: 'rev-3', status: 'pending', isTicked: true } as const;
    const out = renderHideVersion(ctx, { ...view, offered: [...view.offered, waiting] });
    expect(out).toContain('is rejected when you hide it');
    expect(out).toContain('(waiting for review)');
    expect(out).toContain('>Hide the checked versions</button>');
  });

  it('gives the text only to someone who may read it', () => {
    const hidden = { ...view, offered: [], revision: { ...revision, summary: null, hidden: true } };
    const forModerator = renderHideVersion(ctx, hidden);
    expect(forModerator).toContain('<h1>This version is hidden</h1>');
    expect(forModerator).not.toContain('Hidden text');
    expect(forModerator).not.toContain('<form class="form"');
    const text = { source: 'By the <river>.', summary: '' };
    const showAgain = { state: 'x' };
    const before = renderHideVersion(ctx, { ...hidden, mayRead: true, showAgain });
    expect(before).toContain('>Read the hidden text</button>');
    expect(before).toContain('name="action" value="read"');
    const forAdmin = renderHideVersion(ctx, { ...hidden, text, mayRead: true, showAgain });
    expect(forAdmin).not.toContain('>Read the hidden text</button>');
    expect(forAdmin).toContain('By the &lt;river&gt;.');
    expect(forAdmin).toContain('>Show this version</button>');
  });

  it('says who read the text, which needs no reason', () => {
    const at = '2026-03-17T01:00:00.000Z';
    const out = renderHideVersion(ctx, {
      ...view,
      changes: [{ step: 'read', actorName: 'Dot', at, reason: '' }],
    });
    expect(out).toContain('<li><p>Dot read the hidden text.</p> <span');
  });

  it('says why a version is in the list that only its text led to', () => {
    const offer = (found: string | null, hidden = false) =>
      renderHideVersion(ctx, {
        ...view,
        revision: { ...revision, hidden },
        offered: [{ ...revision, id: 'rev-9', isTicked: true, found }],
      });
    expect(renderHideVersion(ctx, view)).not.toContain('every other version with a line');
    expect(offer('Ask <Kim>.')).toContain('Has this line too: “Ask &lt;Kim&gt;.”');
    expect(offer('Ask <Kim>.')).toContain('every other version with a line from this one');
    expect(offer('x'.repeat(200))).toContain(`“${'x'.repeat(120)}…”`);
    expect(offer(null)).toContain('Has the same text as another version of this list.');
    // Moderators can't read the lines of a hidden version.
    expect(offer('Ask <Kim>.', true)).not.toContain('Kim');
    expect(offer('Ask <Kim>.', true)).toContain('Has a line from this version too.');
  });

  it('sends people to the editor first for the current version', () => {
    const out = renderHideVersion(ctx, { ...view, offered: [], isCurrent: true });
    expect(out).toContain('You can’t hide the current version');
    expect(out).toContain('href="/edit/mill"');
  });
});

describe('the answer after hiding', () => {
  const done = { slug: 'mill', revisionId: 'rev-2', count: 1, isPublished: true };

  it('promises no more than hiding does', () => {
    const out = renderVersionsHidden(ctx, { ...done, followsLater: false });
    expect(out).toContain('Search engines and people’s devices can still have a copy.');
    expect(out).toContain('href="/admin/protected/mill"');
    expect(out).not.toContain('within an hour');
    const later = renderVersionsHidden(ctx, {
      ...done,
      count: 3,
      isPublished: false,
      followsLater: true,
    });
    expect(later).toContain('<h1>3 versions are hidden</h1>');
    expect(later).toContain('within an hour');
    expect(later).not.toContain('/admin/protected/');
  });

  it('says that the home page follows after a version is shown again', () => {
    const out = renderVersionShown(ctx, revision);
    expect(out).toContain('<h1>The version is visible again</h1>');
    expect(out).toContain('href="/admin/versions/rev-2"');
  });
});
