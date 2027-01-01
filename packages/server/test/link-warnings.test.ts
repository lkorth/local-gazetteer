import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { D1PageRepository, submitRevision } from '../src/index.js';
import { makeDeps, revision, source } from './helpers.js';
import type { Visitor } from './http.js';
import { postForm, signedIn } from './http.js';

const SLUG = 'the-old-mill';
let visitor: Visitor;

beforeEach(async () => {
  visitor = await signedIn();
  const deps = makeDeps();
  for (const [slug, title, type] of [
    ['courthouse-square', 'Courthouse Square', 'topic'],
    ['old-depot', 'The Depot of 1871', 'topic'],
    ['areas/old-town', 'Old Town', 'description'],
  ] as const)
    await submitRevision(deps, revision(slug, source({ title, type }, 'Text.')), { render: false });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const send = (body: string, action: string) =>
  postForm(`/edit/${SLUG}`, { title: 'The Old Mill', type: 'topic', body, action }, { visitor });

/** The items of the notices above the preview. */
async function notes(body: string): Promise<string[]> {
  const response = await send(body, 'preview');
  expect(response.status).toBe(200);
  const html = await response.text();
  const preview = html.slice(html.indexOf('id="preview-heading"'), html.indexOf('"page-body"'));
  return [...preview.matchAll(/<li>(.*?)<\/li>/gs)].map((item) =>
    (item[1] ?? '').replace(/<[^>]+>/g, ''),
  );
}

describe('the preview', () => {
  it('suggests the page that the author probably meant', async () => {
    expect(
      await notes('[[Courthouse Sqaure]], [[The Depot of 1817]], [[Old Town]] and [[Water Tower]]'),
    ).toEqual([
      'courthouse-sqaure Did you mean “Courthouse Square”? To link to it, write [[Courthouse Square]].',
      'old-town Did you mean “Old Town”? To link to it, write [[areas/old-town]].',
      'the-depot-of-1817 Did you mean “The Depot of 1871”? To link to it, write [[old-depot]].',
      'water-tower',
    ]);
  });

  it('warns about links that lead nowhere', async () => {
    expect(
      await notes(
        '[a](/admin) [[Events]] [b](/Courthouse-Square) [[areas/nowhere]] [c](/courthouse-square#past)',
      ),
    ).toEqual([
      '[[Events]]: The site uses this web address itself, so no page can have it. To link to what’s there, write [Events](/events).',
      '[[areas/nowhere]]: The site has nothing with this name, so readers see plain text. Check the spelling.',
      '/admin: The site uses this web address itself, so there’s no page for readers.',
      '/Courthouse-Square: There’s no page at this web address. Did you mean “Courthouse Square”? To link to it, write [[Courthouse Square]].',
      '/courthouse-square#past: A link can lead to a page, but not to a section of it. Name the section in your text instead.',
    ]);
  });

  it('suggests the entry for an address in its list, and the page for one with a slash', async () => {
    const write = (link: string) => `To link to it, write ${link}.`;
    const notThere = 'There’s no page at this web address. Did you mean';
    expect(
      await notes(
        '[a](/areas/Old-Town) [b](/types/Park) [c](/types/prak) [d](/types/nowhere) [e](/Courthouse-Square/)',
      ),
    ).toEqual([
      `/areas/Old-Town: ${notThere} “Old Town”? ${write('[[areas/old-town]]')}`,
      `/types/Park: ${notThere} “Park”? ${write('[[types/park]]')}`,
      `/types/prak: ${notThere} “Park”? ${write('[[types/park]]')}`,
      '/types/nowhere: There’s no page at this web address.',
      `/Courthouse-Square/: ${notThere} “Courthouse Square”? ${write('[[Courthouse Square]]')}`,
    ]);
  });

  it('has no warning about the list of areas, which is no page', async () => {
    expect(
      await notes('[the areas](/areas) and [[Courthouse Square]] and [[The Old Mill]]'),
    ).toEqual([]);
  });

  it('still finds typos on a site with too many titles to compare', async () => {
    await env.DB.prepare(
      `WITH RECURSIVE numbers (value) AS (
         SELECT 1 UNION ALL SELECT value + 1 FROM numbers WHERE value < 1500)
       INSERT INTO pages (slug, title, type, created_at, updated_at, current_revision_id)
       SELECT 'a-' || value, 'A ' || value, 'topic', 'a', 'a', (SELECT id FROM revisions LIMIT 1)
       FROM numbers`,
    ).run();
    expect(await notes('[[Courthouse Sqaure]], [[Old Twon]] and [[Water Tower]]')).toEqual([
      'courthouse-sqaure Did you mean “Courthouse Square”? To link to it, write [[Courthouse Square]].',
      'old-twon Did you mean “Old Town”? To link to it, write [[areas/old-town]].',
      'water-tower',
    ]);
  });

  it('reads no titles if every link leads somewhere, and goes on if they cannot be read', async () => {
    const titles = vi
      .spyOn(D1PageRepository.prototype, 'pageTitles')
      .mockRejectedValue(new Error('D1 is down'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await notes('[[Courthouse Square]]')).toEqual([]);
    expect(titles).not.toHaveBeenCalled();
    expect(await notes('[[Courthouse Sqaure]]')).toEqual(['courthouse-sqaure']);
    expect(logged).toHaveBeenCalledOnce();
  });

  it('escapes what it repeats', async () => {
    const html = await (await send('[x](/a/<b>"x)', 'preview')).text();
    expect(html).not.toContain('<b>"x');
  });
});

it('publishes a text with such links', async () => {
  const response = await send('[a](/admin#x), [[Events]] and [[Nowhere]]', 'publish');
  expect(response.status).toBe(303);
  expect(await new D1PageRepository(env.DB).getPage(SLUG)).not.toBeNull();
});
