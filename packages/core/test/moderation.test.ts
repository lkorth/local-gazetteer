import { describe, expect, it } from 'vitest';
import type { TrustLevel } from '../src/index.js';
import {
  TRUST_LEVELS,
  canProtectPages,
  canReadEdit,
  canReview,
  canReviewPage,
  decideRevisionStatus,
  editsStillNeeded,
  needsModerator,
  trustLevelAfterPublish,
} from '../src/index.js';

const moderation = { editsUntilTrusted: 3 };
const open = { needsApproval: false };
const protectedPage = { needsApproval: true };

describe('decideRevisionStatus', () => {
  it('holds edits by new accounts for review until the threshold', () => {
    expect(
      decideRevisionStatus(
        { trustLevel: 'new', publishedEditCount: 0, status: 'active' },
        moderation,
        open,
      ),
    ).toBe('pending');
    expect(
      decideRevisionStatus(
        { trustLevel: 'new', publishedEditCount: 3, status: 'active' },
        moderation,
        open,
      ),
    ).toBe('published');
  });

  it('publishes edits by trusted accounts at once', () => {
    for (const trustLevel of ['trusted', 'moderator', 'admin'] as const) {
      expect(
        decideRevisionStatus(
          { trustLevel, publishedEditCount: 0, status: 'active' },
          moderation,
          open,
        ),
      ).toBe('published');
    }
  });

  it('holds edits of a protected page, except by moderators and admins', () => {
    const decide = (trustLevel: TrustLevel, publishedEditCount = 99) =>
      decideRevisionStatus(
        { trustLevel, publishedEditCount, status: 'active' },
        moderation,
        protectedPage,
      );
    // Enough edits for the next one to go live anywhere else.
    expect(decide('new')).toBe('pending');
    expect(decide('new', 0)).toBe('pending');
    expect(decide('trusted')).toBe('pending');
    expect(decide('moderator', 0)).toBe('published');
    expect(decide('admin', 0)).toBe('published');
  });

  it('refuses edits by suspended accounts, on every page', () => {
    for (const page of [open, protectedPage])
      for (const trustLevel of TRUST_LEVELS)
        expect(
          decideRevisionStatus(
            { trustLevel, publishedEditCount: 99, status: 'suspended' },
            moderation,
            page,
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
      while (decideRevisionStatus(next, rules, open) === 'pending') {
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

describe('protected pages', () => {
  const levels = (allowed: (level: TrustLevel) => boolean) => TRUST_LEVELS.filter(allowed);

  it('are chosen by moderators and admins', () => {
    expect(levels(canProtectPages)).toEqual(['moderator', 'admin']);
  });

  it('need a moderator for the edits of everyone else', () => {
    expect(levels((level) => needsModerator(level, protectedPage))).toEqual(['new', 'trusted']);
    expect(levels((level) => needsModerator(level, open))).toEqual([]);
  });

  it('are reviewed by moderators and admins only', () => {
    expect(levels((level) => canReviewPage(level, protectedPage))).toEqual(['moderator', 'admin']);
    expect(levels((level) => canReviewPage(level, open))).toEqual([
      'trusted',
      'moderator',
      'admin',
    ]);
  });
});

describe('canReadEdit', () => {
  const edit = { authorId: 'u-kim', status: 'published' } as const;
  const visitors = [
    null,
    { id: 'u-sam', trustLevel: 'new' },
    { id: 'u-kim', trustLevel: 'new' },
    { id: 'u-sam', trustLevel: 'trusted' },
    { id: 'u-sam', trustLevel: 'moderator' },
  ] as const;

  it('lets everyone read what went live or waits for review', () => {
    for (const status of ['published', 'pending', 'reverted'] as const)
      for (const visitor of visitors) expect(canReadEdit({ ...edit, status }, visitor)).toBe(true);
  });

  it('lets everyone read an edit that went live together with newer changes', () => {
    const combined = { ...edit, status: 'pending', replaced: true, combinedAs: 'r' } as const;
    for (const visitor of visitors) {
      expect(canReadEdit(combined, visitor)).toBe(true);
      expect(canReadEdit({ ...combined, hidden: true }, visitor)).toBe(false);
    }
  });

  it('keeps a rejected and a replaced edit to its author and reviewers', () => {
    for (const change of [{ status: 'rejected' }, { status: 'pending', replaced: true }] as const)
      expect(visitors.map((visitor) => canReadEdit({ ...edit, ...change }, visitor))).toEqual([
        false,
        false,
        true,
        true,
        true,
      ]);
  });
});
