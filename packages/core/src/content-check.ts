import type { GazetteerConfig } from './config.js';
import { footnoteProblems } from './footnotes.js';
import { parsePageSource } from './frontmatter.js';
import { renderMarkdown } from './markdown.js';
import { linkedEntries, routesFor } from './routes.js';
import { parseEntrySlug } from './slug.js';
import type { Vocabulary } from './vocabulary.js';
import { currentSlug, descriptionSlug } from './vocabulary.js';

/** A page of an instance's content folder. */
export interface ContentPage {
  /** For example `elm-park`, or `areas/old-town` for a description page. */
  slug: string;
  /** The whole file: frontmatter and Markdown. */
  source: string;
}

export interface ContentProblem {
  /** The page to fix, the description page that an area lacks, or the entry of `wantedPages`. */
  slug: string;
  /** What is wrong and how to fix it. */
  message: string;
}

export interface ContentCheckOptions {
  /**
   * Slugs that pages link to and nobody has written yet. Links to them are no problem. A slug
   * that has a page by now, or that no page links to, is one, so the list stays current.
   */
  wantedPages?: readonly string[];
  /**
   * Report tags that readers would not see, because they are neither approved nor an alias of an
   * approved tag. Default: false.
   */
  approvedTagsOnly?: boolean;
}

/**
 * Checks the pages that an instance keeps as files, before they reach the site. Returns the
 * problems in the order of the pages, then the areas without a description page, then the
 * outdated wanted pages. Empty if there are none.
 *
 * A page that cannot be read gives only the errors of its frontmatter. Links to it are fine.
 */
export function checkContent(
  pages: readonly ContentPage[],
  config: GazetteerConfig,
  vocabulary: Vocabulary,
  options: ContentCheckOptions = {},
): ContentProblem[] {
  const routes = routesFor(config);
  const entry = linkedEntries(routes, vocabulary);
  const slugs = new Set(pages.map((page) => page.slug));
  const wanted = new Set(options.wantedPages);
  const linked = new Set<string>();
  const problems: ContentProblem[] = [];
  let allRead = true;

  /** What is wrong with a link, or null. `isWikiLink` is false for a Markdown link only. */
  const linkProblem = (target: string, isWikiLink: boolean): string | null => {
    const isEntry = parseEntrySlug(target) !== null;
    // An area path has no page, but it leads to the list of areas. A wiki link to it works too,
    // but looks like a link to a missing page.
    if (!isEntry && !routes.isValidPageSlug(target))
      return isWikiLink
        ? `the wiki link to "${target}" looks like a link to a missing page: write it as [text](/${routes.areaPath})`
        : null;
    if (wanted.has(target)) return null;
    if (isEntry)
      return entry(target)
        ? null
        : `the link to "${target}" shows as plain text, because the vocabulary has no such entry in use: fix the link or add the entry`;
    return slugs.has(target)
      ? null
      : `the link to "${target}" leads to no page: fix the link or add the page`;
  };

  const seen = new Set<string>();
  for (const { slug, source } of pages) {
    const report = (...messages: string[]) =>
      problems.push(...messages.map((message) => ({ slug, message })));

    if (seen.has(slug)) report('more than one page has this slug: rename or remove one of them');
    seen.add(slug);

    const parsed = parsePageSource(source, config, vocabulary);
    if (!parsed.ok) {
      allRead = false;
      report(...parsed.errors);
      continue;
    }
    const { frontmatter, body } = parsed.value;
    report(...routes.checkPage(slug, frontmatter, vocabulary));

    if (options.approvedTagsOnly)
      for (const tag of frontmatter.tags)
        if (!currentSlug(vocabulary, 'tags', tag))
          report(`the tag "${tag}" is not approved: add it to the vocabulary or remove it`);

    // `renderMarkdown` asks this question about wiki links only.
    const wikiLinks = new Set<string>();
    const pageExists = (target: string) => {
      wikiLinks.add(target);
      return slugs.has(target);
    };
    const { links } = renderMarkdown(body, { siteOrigin: config.site.origin, pageExists, entry });
    for (const target of links) {
      linked.add(target);
      const problem = linkProblem(target, wikiLinks.has(target));
      if (problem) report(problem);
    }

    report(...footnoteProblems(body));
  }

  for (const area of vocabulary.areas) {
    const slug = descriptionSlug('areas', area.slug);
    if (!slugs.has(slug))
      problems.push({ slug, message: `the area "${area.name}" needs a description page` });
  }

  for (const slug of wanted) {
    if (slugs.has(slug) || entry(slug))
      problems.push({ slug, message: 'this exists now: remove it from the wanted pages' });
    // The links of a page that cannot be read are unknown.
    else if (allRead && !linked.has(slug))
      problems.push({ slug, message: 'no page links to this: remove it from the wanted pages' });
  }
  return problems;
}
