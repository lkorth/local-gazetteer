import {
  QUESTION_TYPES,
  RATE_LIMITS,
  checkContent,
  checkPhotoCorrection,
  mainPhotoOf,
  checkAnswer,
  checkQuestionForm,
  checkReport,
  checkQuestionList,
  pageSections,
  parsePageSource,
  parseQuestionList,
  photosNamedIn,
  splitFrontmatter,
  textHints,
  validateConfig,
  vocabularyFromSeed,
} from '@local-gazetteer/core';
import { REBUILD_CRON } from '@local-gazetteer/server';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { unstable_readConfig } from 'wrangler';
import config from '../gazetteer.config.js';
import seed from '../gazetteer.seed.js';
import { AREA_BOXES, generatePlaces } from '../scripts/content/generate.js';
import { loadContentDir } from '../scripts/content/load.js';
import { SEED_PHOTOS } from '../scripts/content/photos.js';
import { SEED_QUESTIONS } from '../scripts/content/questions.js';
import { SEED_REPORTS } from '../scripts/content/reports.js';
import { buildSeedPlan, roughDraft } from '../scripts/content/plan.js';
import { Rng } from '../scripts/content/rng.js';
import { NEW_EDITOR, TRUSTED_EDITOR } from '../scripts/content/users.js';

const vocabulary = vocabularyFromSeed(seed);
const handWritten = loadContentDir(path.join(import.meta.dirname, '..', 'content'));
const sourceOf = (slug: string) => handWritten.find((p) => p.slug === slug)?.source ?? '';
const options = {
  seed: 1871,
  now: new Date('2026-12-01T00:00:00.000Z'),
  generatedCount: 80,
  days: 400,
};

describe('Anytown config', () => {
  it('is valid', () => {
    expect(validateConfig(config)).toEqual([]);
  });

  it('has a seed that keeps the defaults it does not remove and adds its own types', () => {
    const slugs = vocabulary.placeTypes.map((t) => t.slug);
    expect(slugs).toEqual(expect.arrayContaining(['cafe', 'worship', 'mill', 'covered-bridge']));
    expect(slugs).not.toContain('golf-course');
  });

  it('places every area box inside the map bounds', () => {
    const { sw, ne } = config.map.bounds;
    for (const slug of vocabulary.areas.map((a) => a.slug)) {
      const box = AREA_BOXES[slug];
      expect(box, slug).toBeDefined();
      expect(box!.lat[0]).toBeGreaterThanOrEqual(sw.lat);
      expect(box!.lat[1]).toBeLessThanOrEqual(ne.lat);
      expect(box!.lng[0]).toBeGreaterThanOrEqual(sw.lng);
      expect(box!.lng[1]).toBeLessThanOrEqual(ne.lng);
    }
  });
});

describe('hand-written content', () => {
  it('has at least 30 pages', () => {
    expect(handWritten.length).toBeGreaterThanOrEqual(30);
  });

  // Some tags wait for a moderator on purpose, so the check leaves the tags out.
  // It reads every page, which can take longer than the usual limit on a busy machine.
  it('has no mistakes in the pages, the links and the footnotes', { timeout: 60_000 }, () => {
    expect(checkContent(handWritten, config, vocabulary)).toEqual([]);
  });

  it('gets no hints from the editor', () => {
    const hints = handWritten.flatMap(({ slug, source }) =>
      textHints(splitFrontmatter(source)?.body ?? '').map(({ words }) => `${slug}: ${words}`),
    );
    expect(hints).toEqual([]);
  });

  it('has an example of a list of questions that a site can import', () => {
    const file = path.join(import.meta.dirname, '..', 'content', 'questions.yaml');
    const list = parseQuestionList(readFileSync(file, 'utf8'));
    const { ready, problems } = checkQuestionList(list, handWritten, config, vocabulary);
    expect(problems).toEqual([]);
    expect(ready).toHaveLength(list.questions.length);
  });

  it('names only photos that the seed uploads, older than every page', () => {
    const { site } = config;
    const named = handWritten.flatMap(({ source }) => [
      ...photosNamedIn(source, site.origin),
      ...[mainPhotoOf(source)].filter((id) => id !== null),
    ]);
    const used = SEED_PHOTOS.filter(({ id }) => named.includes(id));
    expect(new Set(named).size).toBe(used.length);
    // Both shapes, because a phone shows them in different ways.
    const tower = SEED_PHOTOS.find(({ id }) => mainPhotoOf(sourceOf('anytown-water-tower')) === id);
    expect(tower?.drawing).toContain('width="1200" height="1600"');
    expect(mainPhotoOf(sourceOf('hartwell-feed-and-seed'))).not.toBeNull();
    expect(used.some(({ hiddenFor }) => hiddenFor !== undefined)).toBe(true);
    // The page of this one has everything that a photo can say, with a link to the original.
    expect(used.some(({ details }) => details.sourceUrl !== undefined)).toBe(true);
    for (const { daysAgo } of used) expect(daysAgo).toBeGreaterThan(options.days);
  });

  it('puts the photo that waits into an edit that waits, and not the one that is public', () => {
    const { revisions } = buildSeedPlan(config, vocabulary, handWritten, options);
    const added = revisions.find(({ summary }) => summary === 'Added a photo');
    const [id] = photosNamedIn(added?.source ?? '', config.site.origin).slice(-1);
    const photo = SEED_PHOTOS.find((one) => one.id === id);
    expect(photo).toMatchObject({ uploaderId: NEW_EDITOR.id });
    expect(photo?.correction).toBeUndefined();
  });

  it('has a correction of a photo that waits, by a new account', () => {
    const corrected = SEED_PHOTOS.filter(({ correction }) => correction);
    expect(corrected).toHaveLength(1);
    for (const { uploaderId, details, correction } of corrected) {
      expect(uploaderId).toBe(NEW_EDITOR.id);
      const now = { license: null, sourceUrl: null, ...details, licenseUrl: null };
      expect(checkPhotoCorrection(now, correction?.changes ?? {})).toMatchObject({ ok: true });
    }
  });

  it('has reports that the form would take, about what the demo has', () => {
    for (const { kind, about, reason, text } of SEED_REPORTS) {
      expect(checkReport({ reason, text })).toEqual({ ok: true, reason, text });
      if (kind === 'page') expect(sourceOf(about), about).not.toBe('');
      if (kind === 'photo') expect(SEED_PHOTOS.some(({ id }) => id === about)).toBe(true);
      if (kind === 'question') expect(SEED_QUESTIONS.some((q) => q.text === about)).toBe(true);
    }
  });

  it('lists ten years of pumpkin weigh-off champions', () => {
    const page = handWritten.find((p) => p.slug === 'great-anytown-pumpkin-weigh-off');
    const years = page?.source.match(/^\| (20\d\d) \|/gm) ?? [];
    expect(years).toHaveLength(10);
  });
});

describe('generated content', () => {
  it('is the same for the same seed', () => {
    const a = generatePlaces(new Rng(1), vocabulary, 20, new Set());
    const b = generatePlaces(new Rng(1), vocabulary, 20, new Set());
    expect(a).toEqual(b);
  });

  it('produces valid, unique pages that do not reuse taken slugs', () => {
    const taken = new Set(handWritten.map((p) => p.slug));
    const pages = generatePlaces(new Rng(7), vocabulary, 80, taken);
    expect(pages).toHaveLength(80);
    expect(new Set(pages.map((p) => p.slug)).size).toBe(80);
    for (const page of pages) {
      expect(taken.has(page.slug)).toBe(false);
      const result = parsePageSource(page.source, config, vocabulary);
      expect(result.ok ? [] : result.errors, page.slug).toEqual([]);
    }
  });

  it('says in the text what the summary says, because the page shows only the text', () => {
    for (const { slug, frontmatter, body } of generatePlaces(
      new Rng(7),
      vocabulary,
      80,
      new Set(),
    )) {
      const words = frontmatter.summary?.match(/[\w-]+/g) ?? [];
      // The summary of a café is a slogan, and only the pastry in it is a fact.
      const facts = words.filter((w) => !/^(a|an|from|conversation)$/i.test(w));
      for (const fact of facts) expect(body.toLowerCase(), slug).toContain(fact.toLowerCase());
    }
  });

  it('stops when it runs out of unique names', () => {
    expect(generatePlaces(new Rng(1), vocabulary, 5_000, new Set()).length).toBeLessThan(5_000);
  });
});

describe('buildSeedPlan', () => {
  const plan = buildSeedPlan(config, vocabulary, handWritten, options);

  it('includes every page and is deterministic', () => {
    expect(plan.pageCount).toBe(handWritten.length + 80);
    expect(new Set(plan.revisions.map((r) => r.slug)).size).toBe(plan.pageCount);
    expect(buildSeedPlan(config, vocabulary, handWritten, options)).toEqual(plan);
  });

  it('orders revisions oldest first, all before now', () => {
    const times = plan.revisions.map((r) => r.createdAt);
    expect([...times].sort()).toEqual(times);
    expect(times.at(-1)! <= options.now.toISOString()).toBe(true);
    expect(times[0]! >= new Date(options.now.getTime() - 400 * 86_400_000).toISOString()).toBe(
      true,
    );
  });

  it('starts multi-paragraph pages as stubs and ends with the full source', () => {
    const revisions = plan.revisions.filter((r) => r.slug === 'statue-of-cornelius-pratt');
    expect(revisions.length).toBeGreaterThanOrEqual(2);
    expect(revisions[0]!.source.length).toBeLessThan(revisions[1]!.source.length);
    expect(revisions.at(-1)!.source).toBe(
      handWritten.find((p) => p.slug === 'statue-of-cornelius-pratt')!.source,
    );
  });

  it('changes the page in every revision', () => {
    const last = new Map<string, string>();
    for (const r of plan.revisions.filter((r) => r.authorId !== NEW_EDITOR.id)) {
      expect(r.source, `${r.slug} at ${r.createdAt}`).not.toBe(last.get(r.slug));
      last.set(r.slug, r.source);
    }
  });

  it('includes edits by a new account for the review queue', () => {
    expect(plan.revisions.filter((r) => r.authorId === NEW_EDITOR.id)).toHaveLength(3);
  });

  it('has questions of every type on pages and in sections that exist', () => {
    for (const { pageSlug, text, type, section } of SEED_QUESTIONS) {
      const page = handWritten.find((p) => p.slug === pageSlug);
      const sections = pageSections(page?.source.split('---\n').slice(2).join('---\n') ?? '');
      const form = { text, type, section: section ?? '' };
      expect(page, pageSlug).toBeDefined();
      expect(checkQuestionForm(form, sections), text).toEqual({
        ok: true,
        details: { text, type, section },
      });
    }
    const open = SEED_QUESTIONS.filter((q) => !q.then && !q.isWithdrawn);
    expect(new Set(open.map((q) => q.type))).toEqual(new Set(QUESTION_TYPES));
    for (const { answers = [], daysAgo } of SEED_QUESTIONS)
      for (const answer of answers) {
        expect(checkAnswer(answer.text)).toEqual({ ok: true, text: answer.text });
        expect(answer.daysAgo).toBeLessThan(daysAgo);
      }
    // One edit that is live and one that waits answer a question, each about its own page.
    const answers = plan.revisions.filter((r) => r.answers !== undefined);
    expect(answers.map((r) => r.authorId).sort()).toEqual(
      [TRUSTED_EDITOR.id, NEW_EDITOR.id].sort(),
    );
    for (const { slug, answers: text } of answers)
      expect(open.find((q) => q.text === text)?.pageSlug).toBe(slug);
  });

  it('protects the writing guide, and has a valid change to it by a trusted account', () => {
    const guide = plan.protectedPages.find((p) => p.slug === config.site.writingGuide?.slug);
    const suggestion = guide!.suggestion!;
    expect(suggestion.authorId).toBe(TRUSTED_EDITOR.id);
    expect(suggestion.source).not.toBe(
      handWritten.find((page) => page.slug === suggestion.slug)?.source,
    );
    expect(parsePageSource(suggestion.source, config, vocabulary).ok).toBe(true);
    const site = { ...config.site };
    delete site.writingGuide;
    delete site.privacyPage;
    const without = buildSeedPlan({ ...config, site }, vocabulary, handWritten, options);
    expect(without.protectedPages).toEqual([]);
  });

  it('has the privacy page, protected and without a photo', () => {
    const slug = config.site.privacyPage?.slug;
    expect(plan.protectedPages.map((p) => p.slug)).toEqual([config.site.writingGuide?.slug, slug]);
    const page = handWritten.find((p) => p.slug === slug);
    const parsed = parsePageSource(page!.source, config, vocabulary);
    if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
    // Readers outside a limit on reading can open this page, but no photo (decision 0038).
    expect(parsed.value.frontmatter.mainPhoto).toBeUndefined();
    expect(page!.source).not.toContain('![');
  });

  it('hides versions between two others that stay, and the page no longer has their text', () => {
    const [hiding, ...others] = plan.hiddenVersions;
    expect(others).toEqual([]);
    const history = plan.revisions.filter((r) => r.slug === hiding?.slug);
    const start = history.findIndex((r) => r.createdAt === hiding?.from);
    expect(start).toBeGreaterThan(1);
    const [first, second, last, ...later] = history.slice(start);
    expect(later).toEqual([]);
    const isPrivate = /caretaker/;
    expect(first?.source).toMatch(isPrivate);
    expect(second?.source).toMatch(isPrivate);
    expect(last?.source).toBe(handWritten.find((p) => p.slug === hiding?.slug)?.source);
    expect(last?.summary).toBe('Took out private details');
    expect(hiding!.at > last!.createdAt).toBe(true);
  });

  it('refuses invalid hand-written content', () => {
    expect(() =>
      buildSeedPlan(config, vocabulary, [{ slug: 'bad', source: '# no frontmatter' }], options),
    ).toThrow(/bad\.md is invalid/);
  });
});

describe('roughDraft', () => {
  const page = '---\ntitle: The Mill\n---\n\nBuilt by the river.\nStill standing.\n';

  it('puts a typo in the text, never in the frontmatter', () => {
    expect(roughDraft(page)).toEqual({
      source: '---\ntitle: The Mill\n---\n\nBuilt by teh river.\nStill standing.\n',
      summary: 'Fixed a typo',
    });
  });

  it('drops the last line when there is no word to misspell', () => {
    expect(roughDraft('---\ntitle: A\n---\n\nOne line.\nTwo lines.\n')).toEqual({
      source: '---\ntitle: A\n---\n\nOne line.\n',
    });
  });
});

describe('Rng', () => {
  it('refuses to pick from an empty list', () => {
    expect(() => new Rng(1).pick([])).toThrow();
  });
});

describe('Wrangler configuration', () => {
  const config = unstable_readConfig({
    config: path.join(import.meta.dirname, '..', 'wrangler.jsonc'),
  });

  it('keeps the log of the Worker, without the requests and their IP addresses', () => {
    expect(config.observability?.logs).toEqual({ enabled: true, invocation_logs: false });
  });

  it('can make the sizes of photos', () => {
    expect(config.images).toEqual({ binding: 'IMAGES' });
  });

  it('runs the scheduled job once an hour, and goes on with an update of all pages in between', () => {
    expect(config.triggers.crons).toEqual(['17 * * * *', REBUILD_CRON]);
  });

  it('gives the search limiter the numbers of the engine', () => {
    const { ratelimits } = config;
    expect(ratelimits.map(({ name, simple }) => ({ name, simple }))).toEqual([
      {
        name: 'SEARCH_LIMITER',
        simple: {
          limit: RATE_LIMITS.search.requests,
          period: RATE_LIMITS.search.periodSeconds,
        },
      },
    ]);
  });
});
