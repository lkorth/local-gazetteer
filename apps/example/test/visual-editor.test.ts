import { parsePageSource, renderMarkdown, vocabularyFromSeed } from '@local-gazetteer/core';
import { visualText } from '@local-gazetteer/editor/testing';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import config from '../gazetteer.config.js';
import seed from '../gazetteer.seed.js';
import { loadContentDir } from '../scripts/content/load.js';
import { buildSeedPlan } from '../scripts/content/plan.js';

/**
 * Every demo page goes through the visual editor (decision 0037): open it, add a word, save. Only
 * the block with the word may differ. An instance can do the same with its own pages.
 */

const vocabulary = vocabularyFromSeed(seed);
const plan = buildSeedPlan(
  config,
  vocabulary,
  loadContentDir(path.join(import.meta.dirname, '..', 'content')),
  { seed: 1871, now: new Date('2026-12-31T12:00:00Z'), generatedCount: 80, days: 400 },
);
const latest = new Map(plan.revisions.map(({ slug, source }) => [slug, source]));
const pages = [...latest].map(([slug, source]) => {
  const page = parsePageSource(source, config, vocabulary);
  if (!page.ok) throw new Error(`${slug} doesn’t parse`);
  return { slug, body: page.value.body };
});

/** The same page as people type it. Prettier keeps the files of the demo tidier than that. */
const messy = (body: string) =>
  body
    .split('\n')
    .map((line, i) => {
      if (line.startsWith('|'))
        return line.replace(/ +\|/g, ' |').replace(/-{3,}/g, '---').replace(/^\| /, '|');
      if (line.startsWith('- ')) return `*   ${line.slice(2)}`;
      if (line.startsWith('## ')) return i % 2 ? `${line} ##` : line;
      // A line break in the middle of a paragraph, and no sign of Markdown after it.
      return /^[A-Z]/.test(line) ? line.replace(/^(.{40,70}[a-z]) (?=[a-z])/, '$1\n') : line;
    })
    .join('\n')
    .replace(/\*\*([^*\n]+)\*\*/g, '__$1__')
    .replace(/^(## .*)\n\n/gm, '$1\n')
    .replace(/\n\n(?=## )/g, '\n\n\n')
    .replace(/\.\n$/, '.  \n\n');

/** The HTML without the ids of headings, which come from their words and change with them. */
const render = (markdown: string) =>
  renderMarkdown(markdown, { siteOrigin: 'https://anytown.example' })
    .html.replace(/(<h[1-6]) id="[^"]*"/g, '$1')
    .replace(/\s+/g, ' ');

describe.each([
  ['as they are', (body: string) => body],
  ['as people type them', messy],
])('the demo pages %s', (_, change) => {
  let visual: Awaited<ReturnType<typeof visualText>>;
  beforeAll(async () => {
    visual = await visualText();
  });

  it('change only where someone wrote', () => {
    expect(pages.length).toBeGreaterThan(0);
    for (const { slug, body } of pages) {
      const source = change(body);
      const one = visual.open(source);
      if (!one) throw new Error(`The visual editor can’t show ${slug}`);
      expect(one.markdown, slug).toBe(source);

      const before = one.text.write(one.doc);
      const blocks = one.doc.children;
      const spots: { at: number; block: number; hasPhoto: boolean }[] = [];
      one.doc.forEach((block, offset, index) => {
        const add = (at: number, hasPhoto: boolean) => spots.push({ at, block: index, hasPhoto });
        const hasPhoto = (node: typeof block) =>
          node.children.some(({ type }) => type.name === 'image');
        if (block.isTextblock) add(offset + 1 + block.content.size, hasPhoto(block));
        else
          block.descendants((node, pos) => {
            if (node.isTextblock) add(offset + 2 + pos + node.content.size, hasPhoto(node));
          });
      });
      // The first, one in the middle and the last.
      const chosen = new Set([spots[0], spots[spots.length >> 1], spots.at(-1)]);
      for (const spot of chosen) {
        if (!spot) continue;
        const { at, hasPhoto } = spot;
        // A page without words has one line to write in, and no block.
        const place = before.places[
          before.nodes.indexOf(blocks[spot.block] as (typeof blocks)[number])
        ] ?? {
          from: 0,
          to: 0,
        };
        one.change((tr) => tr.insertText('Zebra', at));
        const now = one.settle();
        expect(now.problem, slug).toBeNull();
        if (!source.trim()) expect(now.markdown).toBe('Zebra');
        else expect(now.markdown.endsWith(source.slice(place.to)), slug).toBe(true);
        expect(now.markdown.startsWith(source.slice(0, place.from)), slug).toBe(true);
        expect(now.markdown.split('Zebra'), slug).toHaveLength(2);
        // A photo with words next to it shows in another way.
        if (!hasPhoto) expect(render(now.markdown).replace('Zebra', ''), slug).toBe(render(source));
        one.change((tr) => tr.delete(at, at + 5));
        expect(one.markdown, slug).toBe(source);
      }
    }
  }, 120_000);
});
