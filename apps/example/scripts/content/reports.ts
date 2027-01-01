import type { ReportAction, ReportReason, ReportTarget } from '@local-gazetteer/core';

/** A report from a reader, for the review queue of the demo. */
export interface SeedReport extends Omit<ReportTarget, 'target'> {
  /** The slug of a page, the id of a photo or the words of a question. */
  about: string;
  /** Null for someone without an account. */
  reporterId: string | null;
  reason: ReportReason;
  text: string;
  daysAgo: number;
  /** How a moderator closed it. Left out for an open one. */
  closedAs?: ReportAction;
}

/** Oldest first, as they came in. */
export const SEED_REPORTS: readonly SeedReport[] = [
  {
    kind: 'page',
    about: 'senior-rock',
    reporterId: null,
    reason: 'harmful',
    text: 'this rock is ugly and so is the paint',
    daysAgo: 6,
    closedAs: 'dismissed',
  },
  {
    kind: 'page',
    about: 'luckys-diner',
    reporterId: null,
    reason: 'wrong',
    text: 'They take cards now. There’s a sign on the door, and I paid with mine on Sunday.',
    daysAgo: 3,
  },
  {
    kind: 'photo',
    about: '8ba9f0c179bec1d819657d1385e4865e',
    reporterId: null,
    reason: 'copyright',
    text: 'My sister took this one. It hangs in her hallway.\n\nShe doesn’t mind if it stays, but her name should be on it.',
    daysAgo: 2,
  },
  {
    kind: 'page',
    about: 'luckys-diner',
    reporterId: 'u-newbie',
    reason: 'wrong',
    text: 'the part about cash only is out of date',
    daysAgo: 1,
  },
  {
    kind: 'question',
    about: 'Which house in Old Town is the oldest one that still stands?',
    reporterId: 'u-alum88',
    reason: 'private',
    text: 'The answer points to the house of a family who still lives there.',
    daysAgo: 0.1,
  },
];
