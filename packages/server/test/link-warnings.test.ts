import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { D1PageRepository, submitRevision } from '../src/index.js';
import { makeDeps, revision, source } from './helpers.js';
import type { Visitor } from './http.js';
import { postForm, signedIn } from './http.js';

const SLUG = 'the-old-mill';
let visitor: Visitor;

let write: (slug: string, title: string, type: string, body: string) => Promise<void>;

beforeEach(async () => {
  visitor = await signedIn();
  const deps = makeDeps();
  write = async (slug, title, type, body) => {
    const sent = revision(slug, source({ title, type }, body));
    expect(await submitRevision(deps, sent, { render: false })).toMatchObject({ ok: true });
  };
  await write('courthouse-square', 'Courthouse Square', 'topic', 'Text.');
  await write('old-depot', 'The Depot of 1871', 'topic', 'Text.');
  await write('areas/old-town', 'Old Town', 'description', 'Text.');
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
      '/courthouse-square#past: The page has no section with this name. Check the words of the heading.',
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

  it('warns about a section only if the page has none with these words', async () => {
    await write('elm-park', 'Elm Park', 'topic', '## Early history\n\nOld.\n\n## История\n\nOld.');
    await write('types/park', 'Park', 'description', '## Dogs\n\nYes.');
    const reason = 'The page has no section with this name. Check the words of the heading.';
    expect(
      await notes(
        [
          '## Food',
          '[[#Food]] [[#Foot]] [x](/the-old-mill#food) [y](/the-old-mill#foot)',
          '[[Elm Park#Early history]] [[Elm Park#История]] [[Elm Park#Early hist]] [z](/elm-park#главная)',
          '[[types/park#Dogs]] [[types/park#Cats]] [[areas/riverside#Food]] [[Nowhere#Food]]',
        ].join('\n\n'),
      ),
    ).toEqual([
      'nowhere',
      `#foot: ${reason}`,
      `/the-old-mill#foot: ${reason}`,
      `/elm-park#early-hist: ${reason}`,
      `/elm-park#главная: ${reason}`,
      `/types/park#cats: ${reason}`,
      `/areas/riverside#food: ${reason}`,
    ]);
  });

  it('reads no page without a link to a section of it, and goes on if none can be read', async () => {
    const sources = vi
      .spyOn(D1PageRepository.prototype, 'currentSources')
      .mockRejectedValue(new Error('D1 is down'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await notes('[[Courthouse Square]] [[#Food]] [x](/the-old-mill#food)')).toHaveLength(2);
    expect(sources).not.toHaveBeenCalled();
    expect(await notes('[[Courthouse Square#Food]]')).toEqual([]);
    expect(logged).toHaveBeenCalledOnce();
  });

  it('reads only as much text as it looks at, and goes on after a page that is too long', async () => {
    const long = `## History\n\n${'word '.repeat(7_000)}`;
    for (const slug of ['a', 'b', 'c', 'd']) await write(slug, slug, 'topic', long);
    await write('short', 'Short', 'topic', '## History\n\nOld.');
    const sources = vi.spyOn(D1PageRepository.prototype, 'currentSources');
    const links = ['a', 'b', 'c', 'd', 'short'].map((slug) => `[x](/${slug}#food)`);
    const shown = await notes(links.join(' '));
    expect(shown.map((note) => note.split(':')[0])).toEqual(['/a#food', '/b#food', '/short#food']);
    const read = await (sources.mock.results[0]?.value as ReturnType<
      D1PageRepository['currentSources']
    >);
    expect([...read].map(([slug, text]) => [slug, text === null])).toEqual([
      ['a', false],
      ['b', false],
      ['c', true],
      ['d', true],
      ['short', false],
    ]);
  });

  it('looks at no more than twenty pages', async () => {
    const sources = vi
      .spyOn(D1PageRepository.prototype, 'currentSources')
      .mockResolvedValue(new Map());
    await notes(Array.from({ length: 30 }, (_, i) => `[x](/page-${i}#food)`).join(' '));
    expect(sources.mock.calls[0]?.[0]).toHaveLength(20);
  });

  it('keeps the ids of the sections apart from the ones of the form', async () => {
    const html = await (
      await send('## F body\n\n## Preview heading\n\n## Main\n\n[[#F body]]', 'preview')
    ).text();
    const ids = [...html.matchAll(/ id="([^"]*)"/g)].map((match) => match[1] ?? '');
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    expect(ids.filter((id) => id.startsWith('section-'))).toEqual([
      'section-f-body',
      'section-preview-heading',
      'section-section-main',
    ]);
    expect(html).toContain('<a href="#section-f-body" class="wikilink">F body</a>');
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
