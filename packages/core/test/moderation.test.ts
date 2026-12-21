import { describe, expect, it } from 'vitest';
import { canReview, decideRevisionStatus, trustLevelAfterPublish } from '../src/index.js';

const moderation = { editsUntilTrusted: 3 };

describe('decideRevisionStatus', () => {
  it('holds edits by new accounts for review until the threshold', () => {
    expect(
      decideRevisionStatus(
        { trustLevel: 'new', publishedEditCount: 0, status: 'active' },
        moderation,
      ),
    ).toBe('pending');
    expect(
      decideRevisionStatus(
        { trustLevel: 'new', publishedEditCount: 3, status: 'active' },
        moderation,
      ),
    ).toBe('published');
  });

  it('publishes edits by trusted accounts at once', () => {
    for (const trustLevel of ['trusted', 'moderator', 'admin'] as const) {
      expect(
        decideRevisionStatus({ trustLevel, publishedEditCount: 0, status: 'active' }, moderation),
      ).toBe('published');
    }
  });

  it('refuses edits by suspended accounts', () => {
    expect(
      decideRevisionStatus(
        { trustLevel: 'admin', publishedEditCount: 99, status: 'suspended' },
        moderation,
      ),
    ).toBe('refused');
  });
});

describe('trustLevelAfterPublish', () => {
  it('promotes a new account on its last edit before the threshold', () => {
    expect(
      trustLevelAfterPublish(
        { trustLevel: 'new', publishedEditCount: 1, status: 'active' },
        moderation,
      ),
    ).toBe('new');
    expect(
      trustLevelAfterPublish(
        { trustLevel: 'new', publishedEditCount: 2, status: 'active' },
        moderation,
      ),
    ).toBe('trusted');
  });

  it('never changes other levels', () => {
    expect(
      trustLevelAfterPublish(
        { trustLevel: 'moderator', publishedEditCount: 0, status: 'active' },
        moderation,
      ),
    ).toBe('moderator');
  });
});

describe('canReview', () => {
  it('lets every level except new review', () => {
    expect(canReview('new')).toBe(false);
    expect(canReview('trusted')).toBe(true);
  });
});
