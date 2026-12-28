import {
  RATE_LIMITS,
  linkedEntries,
  parsePageSource,
  renderMarkdown,
  routesFor,
  validateConfig,
  vocabularyFromSeed,
} from '@local-gazetteer/core';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { unstable_readConfig } from 'wrangler';
import config from '../gazetteer.config.js';
import seed from '../gazetteer.seed.js';
import { AREA_BOXES, generatePlaces } from '../scripts/content/generate.js';
import { loadContentDir } from '../scripts/content/load.js';
import { buildSeedPlan, roughDraft } from '../scripts/content/plan.js';
import { Rng } from '../scripts/content/rng.js';
import { NEW_EDITOR } from '../scripts/content/users.js';

const vocabulary = vocabularyFromSeed(seed);
const handWritten = loadContentDir(path.join(import.meta.dirname, '..', 'content'));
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

  it.each(handWritten.map((p) => [p.slug, p.source] as const))('%s is valid', (slug, source) => {
    const result = parsePageSource(source, config, vocabulary);
    expect(result.ok ? [] : result.errors).toEqual([]);
    if (result.ok)
      expect(routesFor(config).checkPage(slug, result.value.frontmatter, vocabulary)).toEqual([]);
  });

  it('has a description page for every area', () => {
    const slugs = new Set(handWritten.map((p) => p.slug));
    const missing = vocabulary.areas.filter((a) => !slugs.has(`areas/${a.slug}`));
    expect(missing.map((a) => a.slug)).toEqual([]);
  });

  it('has no red links: every wiki link names a page that exists', () => {
    const slugs = new Set(handWritten.map((p) => p.slug));
    const missing = handWritten.flatMap((page) => {
      const parsed = parsePageSource(page.source, config, vocabulary);
      if (!parsed.ok) return [];
      const { links } = renderMarkdown(parsed.value.body, {
        siteOrigin: config.site.origin,
        entry: linkedEntries(routesFor(config), vocabulary),
      });
      return links.filter((slug) => !slugs.has(slug)).map((slug) => `${page.slug} -> ${slug}`);
    });
    expect(missing).toEqual([]);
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

  it('includes two edits by a new account for the review queue', () => {
    expect(plan.revisions.filter((r) => r.authorId === NEW_EDITOR.id)).toHaveLength(2);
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
