import { describe, expect, it } from 'vitest';
import type { AppContext, Moderation } from '../src/index.js';
import { renderMessage, renderModeration } from '../src/index.js';
import { ctx as readingCtx, moderation } from './fixtures.js';

const reviewer: Moderation = {
  waitingEdits: 2,
  waitingPhotos: 0,
  waitingQuestions: 0,
  protectsPages: false,
  moderatesPhotos: false,
  moderatesQuestions: false,
  managesVocabulary: false,
  managesAccounts: false,
};
const moderator: Moderation = {
  ...reviewer,
  protectsPages: true,
  moderatesPhotos: true,
  moderatesQuestions: true,
  waitingTags: 0,
};

const context = (may?: Moderation): AppContext => ({
  ...readingCtx,
  account: { displayName: 'Dot', canReview: true },
  csrfToken: 'token-1',
  ...(may ? { moderation: may } : {}),
});
/** The menu of a page at `path`, or null if it has none. */
const menu = (path: string, may?: Moderation) =>
  /<nav class="section-menu".*?<\/nav>/s.exec(
    renderMessage(context(may), { title: 'Hi', path, paragraphs: [] }),
  )?.[0] ?? null;
const paths = (html: string | null) =>
  [...(html ?? '').matchAll(/href="([^"]+)"/g)].map((m) => m[1]);

describe('the menu of the moderation pages', () => {
  it('has only the parts that the role allows', () => {
    expect(paths(menu('/admin', moderation))).toEqual([
      '/admin',
      '/admin/review',
      '/admin/photos',
      '/admin/questions',
      '/admin/protected',
      '/admin/vocabulary/tags',
      '/admin/vocabulary',
      '/admin/accounts',
    ]);
    expect(paths(menu('/admin', moderator))).toEqual([
      '/admin',
      '/admin/review',
      '/admin/photos',
      '/admin/questions',
      '/admin/protected',
      '/admin/vocabulary/tags',
    ]);
  });

  it('is left out if there is only one part, and on other pages', () => {
    expect(menu('/admin/review', reviewer)).toBeNull();
    expect(menu('/account')).toBeNull();
  });

  it('shows how much waits, but no zero and no unknown number', () => {
    const waiting = '(2<span class="visually-hidden"> waiting</span>)';
    expect(menu('/admin', moderator)).toContain(`Review queue ${waiting}</a>`);
    expect(menu('/admin', moderator)).toContain('>Tags</a>');
    expect(menu('/admin', { ...moderation, waitingEdits: null })).toContain('>Review queue</a>');
    // Photos and questions wait in the same place as edits.
    expect(menu('/admin', { ...moderation, waitingPhotos: 3 })).toContain('Review queue (5<');
    expect(menu('/admin', { ...moderation, waitingPhotos: null })).toContain('>Review queue</a>');
    expect(menu('/admin', { ...moderation, waitingQuestions: 1 })).toContain('Review queue (3<');
    expect(menu('/admin', { ...moderation, waitingQuestions: null })).toContain(
      '>Review queue</a>',
    );
  });

  it.each([
    ['/admin', '/admin', 'page'],
    ['/admin/review', '/admin/review', 'page'],
    ['/admin/review/rev-1', '/admin/review', 'true'],
    ['/admin/photos', '/admin/photos', 'page'],
    ['/admin/photos/0123', '/admin/photos', 'true'],
    ['/admin/questions', '/admin/questions', 'page'],
    ['/admin/questions/0123', '/admin/questions', 'true'],
    ['/admin/protected', '/admin/protected', 'page'],
    ['/admin/protected/areas/old-town', '/admin/protected', 'true'],
    ['/admin/vocabulary', '/admin/vocabulary', 'page'],
    ['/admin/vocabulary/types/park', '/admin/vocabulary', 'true'],
    ['/admin/vocabulary/new/area', '/admin/vocabulary', 'true'],
    ['/admin/vocabulary/tags', '/admin/vocabulary/tags', 'page'],
    ['/admin/vocabulary/tags/dogs', '/admin/vocabulary/tags', 'true'],
    ['/admin/vocabulary/new/tag', '/admin/vocabulary/tags', 'true'],
    ['/admin/accounts/u-sam', '/admin/accounts', 'true'],
  ])('marks one link on %s', (path, link, value) => {
    const marked = [
      ...(menu(path, moderation) ?? '').matchAll(/href="([^"]+)" aria-current="(\w+)"/g),
    ];
    expect(marked.map((m) => [m[1], m[2]])).toEqual([[link, value]]);
  });
});

describe('the overview', () => {
  it('lists the parts with what waits there', () => {
    const out = renderModeration(context(moderation), moderation);
    expect(out).toContain('<h1>Moderation</h1>');
    expect(out).toContain('<span class="count">2 waiting</span>');
    expect(out).toContain('<a href="/admin/accounts">Accounts and roles</a>');
    const quiet = renderModeration(context(moderator), { ...moderator, waitingEdits: 0 });
    expect(quiet.match(/Nothing waiting/g)).toHaveLength(2);
    expect(quiet).not.toContain('/admin/accounts');
    const unknown = renderModeration(context(moderator), { ...moderator, waitingEdits: null });
    expect(unknown.match(/class="count"/g)).toHaveLength(1);
  });
});
