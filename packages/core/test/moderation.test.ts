import { describe, expect, it } from 'vitest';
import {
  canReview,
  decideRevisionStatus,
  editsStillNeeded,
  trustLevelAfterPublish,
} from '../src/index.js';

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

describe('editsStillNeeded', () => {
  it.each([0, 1, 3])('is what the other two rules ask for, with a threshold of %i', (threshold) => {
    const rules = { editsUntilTrusted: threshold };
    // Below zero after an admin set the account back to new and an old edit was reverted.
    for (let published = -1; published <= 4; published++) {
      const author = {
        trustLevel: 'new',
        publishedEditCount: published,
        status: 'active',
      } as const;
      let approved = 0;
      let next = { ...author } as Parameters<typeof decideRevisionStatus>[0];
      while (decideRevisionStatus(next, rules) === 'pending') {
        const trustLevel = trustLevelAfterPublish(next, rules);
        next = { ...next, trustLevel, publishedEditCount: next.publishedEditCount + 1 };
        approved++;
      }
      expect(editsStillNeeded(author, rules), `${published} published`).toBe(approved);
    }
  });

  it('is zero for every other account', () => {
    for (const trustLevel of ['trusted', 'moderator', 'admin'] as const)
      expect(
        editsStillNeeded({ trustLevel, publishedEditCount: 0, status: 'active' }, moderation),
      ).toBe(0);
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
