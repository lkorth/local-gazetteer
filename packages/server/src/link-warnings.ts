import type {
  EntryPrefix,
  GazetteerConfig,
  LinkWarning,
  PageLink,
  RenderedMarkdown,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  ENTRY_PREFIXES,
  closeMatcher,
  descriptionTitles,
  linkWarnings,
  linkedEntries,
  pagesOfSectionLinks,
  parseEntrySlug,
  renderMarkdown,
  routesFor,
  slugify,
  splitFrontmatter,
} from '@local-gazetteer/core';
import type { Preview } from '@local-gazetteer/render';
import { LINKS_IN_NOTICE } from '@local-gazetteer/render';
import type { D1PageRepository } from './d1-repository.js';

/**
 * Titles that one preview compares. A site with more pages gets suggestions only from the ones that
 * start like the link, because more titles would make every preview with a new link slower.
 */
const MOST_TITLES = 1_000;
const SAME_LETTERS = 3;

/**
 * What one preview reads of other pages to look for the sections that the text links to. Each page has
 * to be parsed, so the links to sections of further pages get no warning. Twenty pages of a usual
 * length fit, or two of the longest ones.
 */
const MOST_PAGES_WITH_SECTIONS = 20;
const MOST_CHARACTERS = 100_000;

interface CheckDeps {
  repo: D1PageRepository;
  config: GazetteerConfig;
  vocabulary: Vocabulary;
}

/**
 * What the preview says about the links in a text that stay on this site. `slug` is its page, `named`
 * is the text from `renderMarkdown`, and `wikiLinks` has the slugs of its wiki links to pages. It
 * reads other pages only if the text links to their sections, and the titles of the pages only if a
 * link leads nowhere.
 */
export async function checkLinks(
  deps: CheckDeps,
  slug: string,
  named: RenderedMarkdown,
  wikiLinks: ReadonlySet<string>,
  exists: (slug: string) => boolean,
): Promise<Pick<Preview, 'missingLinks' | 'linkWarnings'>> {
  const { repo, vocabulary } = deps;
  const routes = routesFor(deps.config);
  const missing = named.links.filter(
    (slug) => parseEntrySlug(slug) === null && routes.isValidPageSlug(slug) && !exists(slug),
  );
  const warnings = linkWarnings(
    named,
    wikiLinks,
    routes,
    vocabulary,
    await sectionsOf(deps, slug, named),
  );
  /** The name of the page that an address such as `/Elm-Park` or `/places/elm-park/` means. */
  const nameIn = (link: string) => slugify(link.split('/').filter(Boolean).at(-1) ?? '');
  const isForPage = ({ kind, prefix }: LinkWarning) => kind === 'no-page' && !prefix;
  // A text can have thousands of links, so only the ones that the preview shows get a suggestion.
  const names = [
    ...missing.slice(0, LINKS_IN_NOTICE),
    ...warnings
      .slice(0, LINKS_IN_NOTICE)
      .filter(isForPage)
      .map(({ link }) => nameIn(link)),
  ];
  const pages = await suggest(repo, [...new Set(names)].filter(Boolean));
  const withSuggestion = (suggestion?: PageLink | '' | false | null) =>
    suggestion ? { suggestion } : {};
  return {
    missingLinks: missing.map((slug) => ({ slug, ...withSuggestion(pages.get(slug)) })),
    linkWarnings: warnings.map((warning, place) => {
      const { link, prefix } = warning;
      if (isForPage(warning)) return { ...warning, ...withSuggestion(pages.get(nameIn(link))) };
      // The address names the kind, and an entry needs no page of its own.
      const isEntry = prefix && place < LINKS_IN_NOTICE;
      return {
        ...warning,
        ...withSuggestion(isEntry && closeMatcher(entriesOf(vocabulary, prefix))(nameIn(link))),
      };
    }),
  };
}

/**
 * The sections of the pages whose sections the text links to. A page that doesn't exist or can't be
 * read is left out. The text of the page itself is the one in the form.
 */
async function sectionsOf(
  { repo, config, vocabulary }: CheckDeps,
  slug: string,
  named: RenderedMarkdown,
): Promise<Map<string, ReadonlySet<string>>> {
  const routes = routesFor(config);
  const found = new Map<string, ReadonlySet<string>>();
  const pages = pagesOfSectionLinks(named, routes, vocabulary)
    .filter((page) => page !== slug)
    .slice(0, MOST_PAGES_WITH_SECTIONS);
  found.set(slug, new Set(named.sections));
  if (!pages.length) return found;
  try {
    const sources = await repo.currentSources(pages, MOST_CHARACTERS);
    const options = { siteOrigin: config.site.origin, entry: linkedEntries(routes, vocabulary) };
    for (const page of pages) {
      const source = sources.get(page);
      if (source) {
        const { sections } = renderMarkdown(splitFrontmatter(source)?.body ?? source, options);
        found.set(page, new Set(sections));
      }
      // The list of an entry is there without a text too, and then it has no sections.
      if (source === undefined && parseEntrySlug(page)) found.set(page, new Set());
    }
  } catch (error) {
    // Nobody needs the warnings to publish, so the preview goes on without them.
    console.error('looking for the sections of linked pages failed', error);
  }
  return found;
}

const entriesOf = (vocabulary: Vocabulary, prefix: EntryPrefix): PageLink[] =>
  [...descriptionTitles(vocabulary)]
    .filter(([slug]) => parseEntrySlug(slug)?.prefix === prefix)
    .map(([slug, title]) => ({ slug, title }));

async function suggest(
  repo: D1PageRepository,
  names: readonly string[],
): Promise<Map<string, PageLink>> {
  const found = new Map<string, PageLink>();
  if (!names.length) return found;
  try {
    let titles = await repo.pageTitles(MOST_TITLES + 1);
    if (titles.length > MOST_TITLES) {
      const starts = names.flatMap((name) =>
        ['', ...ENTRY_PREFIXES.map((prefix) => `${prefix}/`)].map(
          (before) => before + name.slice(0, SAME_LETTERS),
        ),
      );
      titles = await repo.pageTitles(MOST_TITLES, [...new Set(starts)]);
    }
    const closeMatch = closeMatcher(titles);
    for (const name of names) {
      const match = closeMatch(name);
      if (match) found.set(name, match);
    }
  } catch (error) {
    // They are only hints, so the preview goes on without them.
    console.error('looking for pages with a similar title failed', error);
  }
  return found;
}
