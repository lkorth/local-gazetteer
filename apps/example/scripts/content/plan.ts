import type { GazetteerConfig, Vocabulary } from '@local-gazetteer/core';
import { formatPageSource, parsePageSource, photoLine } from '@local-gazetteer/core';
import { generatePlaces } from './generate.js';
import { SEED_PHOTOS } from './photos.js';
import { LIBRARY_QUESTION, SEATS_QUESTION } from './questions.js';
import { Rng } from './rng.js';
import type { SeedUser } from './users.js';
import { ACTIVE_EDITORS, MODERATOR, NEW_EDITOR, SEED_USERS, TRUSTED_EDITOR } from './users.js';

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
  /** The text of the question in `questions.ts` that the edit answers. */
  answers?: string;
}

export interface SeedProtection {
  slug: string;
  moderatorId: string;
  reason: string;
  at: string;
  suggestion: SeedRevision;
}

export interface SeedPlan {
  users: readonly SeedUser[];
  /** Every revision to submit, oldest first. */
  revisions: SeedRevision[];
  /** Pages to protect after that, each with an edit that then waits for a moderator. */
  protectedPages: SeedProtection[];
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
 * by different editors. A few edits by a new account wait for review, and so does one by a trusted
 * account, because the writing guide is protected.
 */
export function buildSeedPlan(
  config: GazetteerConfig,
  vocabulary: Vocabulary,
  handWritten: readonly SourcePage[],
  options: SeedOptions,
): SeedPlan {
  const rng = new Rng(options.seed);
  const generated = generatePlaces(
    rng,
    vocabulary,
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
    const parsed = parsePageSource(page.source, config, vocabulary);
    if (!parsed.ok)
      throw new Error(`content/${page.slug}.md is invalid:\n- ${parsed.errors.join('\n- ')}`);
    const { frontmatter, body } = parsed.value;

    const paragraphs = body.split(/\n{2,}/);
    const stub = formatPageSource(frontmatter, `${paragraphs[0] ?? ''}\n`);
    const created = start + rng.next() * (options.days - 30) * DAY;
    const [first, second, third] = rng.sample(ACTIVE_EDITORS, 3) as [SeedUser, SeedUser, SeedUser];
    // Some pages get a small, recent touch-up, so recent changes looks alive. The version
    // before it lacks that touch-up, so every revision changes the page.
    const touchUp = rng.chance(0.25) ? roughDraft(page.source) : null;
    const full = touchUp?.source ?? page.source;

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
        source: full,
        summary: rng.pick(EXPAND_SUMMARIES),
        authorId: second.id,
        createdAt: iso(expanded),
      });
    } else {
      revisions.push({
        slug: page.slug,
        source: full,
        summary: rng.pick(FIRST_SUMMARIES),
        authorId: first.id,
        createdAt: iso(created),
      });
    }

    if (touchUp) {
      const touched = options.now.getTime() - rng.next() * 21 * DAY;
      revisions.push({
        slug: page.slug,
        source: page.source,
        summary: touchUp.summary ?? rng.pick(TWEAK_SUMMARIES),
        authorId: third.id,
        createdAt: iso(touched),
      });
    }
  }

  // A photo of the new account waits, and so does the edit that puts it on a page.
  const library = handWritten.find((page) => page.slug === 'anytown-public-library');
  const photo = SEED_PHOTOS.find(
    ({ uploaderId, correction }) => uploaderId === NEW_EDITOR.id && !correction,
  );
  if (library && photo)
    revisions.push({
      slug: library.slug,
      source: `${library.source.trimEnd()}\n\n${photoLine({ ...photo.details, id: photo.id })}\n`,
      summary: 'Added a photo',
      authorId: NEW_EDITOR.id,
      createdAt: iso(options.now.getTime() - DAY / 4),
      answers: LIBRARY_QUESTION,
    });
  // After every other edit of the page.
  const theater = handWritten.find((page) => page.slug === 'the-bijou');
  if (theater)
    revisions.push({
      slug: theater.slug,
      source: `${theater.source.trimEnd()}\n\nThe seats went to the fairgrounds. Six of them still stand next to the pumpkin scale.\n`,
      summary: 'Added what happened to the seats',
      authorId: TRUSTED_EDITOR.id,
      createdAt: iso(options.now.getTime() - DAY / 8),
      answers: SEATS_QUESTION,
    });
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
  return {
    users: SEED_USERS,
    revisions,
    protectedPages: protectedGuide(config, handWritten, options.now),
    pageCount: pages.length,
  };
}

/** The writing guide, whose rules are for all editors, so one of them can only suggest a change. */
function protectedGuide(
  config: GazetteerConfig,
  handWritten: readonly SourcePage[],
  now: Date,
): SeedProtection[] {
  const guide = handWritten.find((page) => page.slug === config.site.writingGuide?.slug);
  if (!guide) return [];
  return [
    {
      slug: guide.slug,
      moderatorId: MODERATOR.id,
      reason:
        'These are the rules for everyone who writes here, so a second person reads a change.',
      at: iso(now.getTime() - 20 * DAY),
      suggestion: {
        slug: guide.slug,
        source: guide.source.replace(
          "Don't name children.\n",
          "Don't name children.\n- Keep license plates out of your photos.\n",
        ),
        summary: 'Added a rule about license plates',
        authorId: TRUSTED_EDITOR.id,
        createdAt: iso(now.getTime() - DAY / 2),
      },
    },
  ];
}

/**
 * The page as it was before a small touch-up: with a typo in its text, or without its last
 * line. Gives the summary that fits the fix, or none for a generic one.
 */
export function roughDraft(source: string): { source: string; summary?: string } {
  const bodyStart = source.indexOf('\n---', 3) + '\n---'.length;
  const head = source.slice(0, bodyStart);
  const body = source.slice(bodyStart);
  const typo = body.replace(' the ', ' teh ');
  if (typo !== body) return { source: head + typo, summary: 'Fixed a typo' };
  const lines = body.trimEnd().split('\n');
  return { source: `${head}${lines.slice(0, -1).join('\n')}\n` };
}

function iso(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString();
}
