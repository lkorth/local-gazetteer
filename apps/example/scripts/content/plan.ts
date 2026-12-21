import type { GazetteerConfig } from '@local-gazetteer/core';
import { formatPageSource, parsePageSource } from '@local-gazetteer/core';
import { generatePlaces } from './generate.js';
import { Rng } from './rng.js';
import type { SeedUser } from './users.js';
import { ACTIVE_EDITORS, NEW_EDITOR, SEED_USERS } from './users.js';

export interface SourcePage {
  slug: string;
  source: string;
}

export interface SeedRevision {
  slug: string;
  source: string;
  summary: string;
  authorId: string;
  createdAt: string;
}

export interface SeedPlan {
  users: readonly SeedUser[];
  /** Every revision to submit, oldest first. */
  revisions: SeedRevision[];
  /** Number of distinct pages that end up published. */
  pageCount: number;
}

export interface SeedOptions {
  seed: number;
  /** The newest revision is a little before this moment. */
  now: Date;
  generatedCount: number;
  /** How far back the history reaches. */
  days: number;
}

const DAY = 24 * 60 * 60 * 1000;

const FIRST_SUMMARIES = [
  'New page',
  'Started this page',
  'Stub, please expand',
  'Created from my notes',
];
const EXPAND_SUMMARIES = [
  'Expanded',
  'Added history and details',
  'Filled in from the Historical Society files',
  'More details',
  'Added a table',
];
const TWEAK_SUMMARIES = ['Fixed a typo', 'Updated hours', 'Added a link', 'Clarified', 'Copyedit'];

/**
 * Builds a believable edit history: each page starts as a stub and grows in later revisions
 * by different editors. A few edits by a new account wait for review.
 */
export function buildSeedPlan(
  config: GazetteerConfig,
  handWritten: readonly SourcePage[],
  options: SeedOptions,
): SeedPlan {
  const rng = new Rng(options.seed);
  const generated = generatePlaces(
    rng,
    config,
    options.generatedCount,
    new Set(handWritten.map((p) => p.slug)),
  );
  const pages: SourcePage[] = [
    ...handWritten,
    ...generated.map(({ slug, source }) => ({ slug, source })),
  ];

  const start = options.now.getTime() - options.days * DAY;
  const revisions: SeedRevision[] = [];

  for (const page of pages) {
    const parsed = parsePageSource(page.source, config);
    if (!parsed.ok)
      throw new Error(`content/${page.slug}.md is invalid:\n- ${parsed.errors.join('\n- ')}`);
    const { frontmatter, body } = parsed.value;

    const paragraphs = body.split(/\n{2,}/);
    const stub = formatPageSource(frontmatter, `${paragraphs[0] ?? ''}\n`);
    const created = start + rng.next() * (options.days - 30) * DAY;
    const [first, second, third] = rng.sample(ACTIVE_EDITORS, 3) as [SeedUser, SeedUser, SeedUser];

    if (paragraphs.length > 1) {
      revisions.push({
        slug: page.slug,
        source: stub,
        summary: rng.pick(FIRST_SUMMARIES),
        authorId: first.id,
        createdAt: iso(created),
      });
      const expanded = created + rng.int(1, 25) * DAY + rng.int(0, 600) * 60_000;
      revisions.push({
        slug: page.slug,
        source: page.source,
        summary: rng.pick(EXPAND_SUMMARIES),
        authorId: second.id,
        createdAt: iso(expanded),
      });
    } else {
      revisions.push({
        slug: page.slug,
        source: page.source,
        summary: rng.pick(FIRST_SUMMARIES),
        authorId: first.id,
        createdAt: iso(created),
      });
    }

    // Some pages get a small, recent touch-up, so recent changes looks alive.
    if (rng.chance(0.25)) {
      const touched = options.now.getTime() - rng.next() * 21 * DAY;
      revisions.push({
        slug: page.slug,
        source: page.source,
        summary: rng.pick(TWEAK_SUMMARIES),
        authorId: third.id,
        createdAt: iso(touched),
      });
    }
  }

  // Edits by the new account wait in the review queue.
  for (const page of rng.sample(handWritten, 2)) {
    revisions.push({
      slug: page.slug,
      source: `${page.source.trimEnd()}\n\nI think this is wrong, my grandpa says it was different.\n`,
      summary: 'Correction',
      authorId: NEW_EDITOR.id,
      createdAt: iso(options.now.getTime() - rng.next() * 3 * DAY),
    });
  }

  revisions.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.slug.localeCompare(b.slug));
  return { users: SEED_USERS, revisions, pageCount: pages.length };
}

function iso(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString();
}
