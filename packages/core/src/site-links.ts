import type { RenderedMarkdown } from './markdown.js';
import { isQuestionId } from './questions.js';
import type { Routes } from './routes.js';
import { linkedEntries } from './routes.js';
import { sectionInHash } from './section-links.js';
import type { EntryPrefix } from './slug.js';
import { RESERVED_SLUGS, parseEntrySlug, slugify } from './slug.js';
import { trimEndOf } from './trim.js';
import type { Vocabulary } from './vocabulary.js';

/** A link in a text that stays on this site and doesn't lead where its author wanted. */
export interface LinkWarning {
  /**
   * `own`: the engine uses the address itself, so no page can have it.
   * `no-page`: no page can be at this address.
   * `no-entry`: the vocabulary has no such entry in use, so the link shows as plain text.
   * `section`: it names a section, and no heading of the page has these words.
   */
  kind: 'own' | 'no-page' | 'no-entry' | 'section';
  /** As the author wrote it, as far as the parser kept it. */
  link: string;
  /** For an address below the list of a kind of entry, such as `/types/nowhere`: which kind. */
  prefix?: EntryPrefix;
  /** A Markdown link to the list that the site shows at the address. */
  instead?: string;
}

/**
 * The pages whose sections a text links to, by their storage slugs, in its order and unique. The
 * text itself isn't one of them, unless it links to its own address.
 */
export function pagesOfSectionLinks(
  { siteLinks }: Pick<RenderedMarkdown, 'siteLinks'>,
  routes: Routes,
  vocabulary: Vocabulary,
): string[] {
  const entry = linkedEntries(routes, vocabulary);
  const slugs = siteLinks.flatMap((link) => {
    const [path = '', section = ''] = splitAt(link, '#');
    return (path && sectionInHash(section) !== null && pageAt(path, routes, entry)) || [];
  });
  return [...new Set(slugs)];
}

/**
 * The links of a text that lead nowhere on this site, without the ones to pages that nobody has
 * written yet. `rendered` is the text from `renderMarkdown`, and `wikiLinks` has the slugs that it
 * gave to `pageExists`, which it does for wiki links only. `sectionsOf` has the ids of the sections
 * of each page that `pagesOfSectionLinks` names. Without them, a link to a section of the page gets
 * no warning.
 */
export function linkWarnings(
  rendered: Pick<RenderedMarkdown, 'links' | 'siteLinks' | 'sections' | 'unlinked'>,
  wikiLinks: ReadonlySet<string>,
  routes: Routes,
  vocabulary: Vocabulary,
  sectionsOf: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): LinkWarning[] {
  const entry = linkedEntries(routes, vocabulary);
  /** A link to what readers find at the address of a wiki link, if there is anything. */
  const ownAddress = (target: string): LinkWarning => {
    const path = `/${slugify(target)}`;
    const isOpen = leadsSomewhere(path, routes, entry);
    return {
      kind: 'own',
      link: `[[${target}]]`,
      ...(isOpen && { instead: `[${target}](${path})` }),
    };
  };
  // The parser doesn't know the area path, so it makes a link of that one.
  const areaPaths = [...wikiLinks].filter((slug) => !routes.isValidPageSlug(slug));
  const warnings = [...rendered.unlinked, ...areaPaths].map(ownAddress);
  for (const slug of rendered.links)
    if (parseEntrySlug(slug) && !entry(slug))
      warnings.push({ kind: 'no-entry', link: `[[${slug}]]` });

  const ownSections = new Set(rendered.sections);
  const hasSection = (path: string, section: string): boolean => {
    if (!path) return ownSections.has(section);
    const slug = pageAt(path, routes, entry);
    // Any other address that leads somewhere shows no text with sections.
    return slug !== null && (sectionsOf.get(slug)?.has(section) ?? true);
  };

  for (const link of rendered.siteLinks) {
    const [path = '', section = ''] = splitAt(link, '#');
    if (path && !leadsSomewhere(path, routes, entry)) {
      const first = path.split('/')[1] ?? '';
      const prefix = routes.entryPrefixIn(path);
      if (prefix) warnings.push({ kind: 'no-page', link: path, prefix });
      // The instance can have a file there, which the engine knows nothing about.
      else if (RESERVED_SLUGS.has(first)) warnings.push({ kind: 'own', link: path });
      // A name with a dot is a file.
      else if (!path.slice(path.lastIndexOf('/') + 1).includes('.'))
        warnings.push({ kind: 'no-page', link: path });
    } else {
      const named = sectionInHash(section);
      if (named !== null && !hasSection(path, named)) warnings.push({ kind: 'section', link });
    }
  }
  return warnings;
}

/** The storage slug of the page that shows its text at the address, or null if none does. */
function pageAt(
  path: string,
  routes: Routes,
  entry: ReturnType<typeof linkedEntries>,
): string | null {
  const target = routes.targetFromPath(path);
  if (target?.kind === 'page') return target.slug;
  const described = target && routes.descriptionSlugOf(target);
  // The address of a retired entry leads to the one that replaces it.
  const current = described && routes.targetFromPath(entry(described)?.path ?? '');
  return current ? routes.descriptionSlugOf(current) : null;
}

/** True if the address can have a page for readers. A page that nobody has written yet counts too. */
function leadsSomewhere(
  path: string,
  routes: Routes,
  entry: ReturnType<typeof linkedEntries>,
): boolean {
  const target = routes.targetFromPath(path);
  // Browsers show this one by themselves.
  if (target?.kind === 'offline') return false;
  const described = target && routes.descriptionSlugOf(target);
  if (target) return !described || entry(described) !== undefined;
  return isOpenToReaders(path, routes);
}

/** True for an address that the server answers for readers on each request, so it's no target. */
function isOpenToReaders(path: string, routes: Routes): boolean {
  const [first = '', ...rest] = trimEndOf(path, '/').slice(1).split('/');
  if (first === 'search') return !rest.length;
  if (first === 'questions')
    return !rest.length || (rest.length === 1 && isQuestionId(rest[0] ?? ''));
  if (first !== 'edit') return false;
  const slug = /^(.+?)(?:\/history|\/revisions\/[^/]+)?$/.exec(rest.join('/'))?.[1];
  return !rest.length || (slug !== undefined && routes.isValidStorageSlug(slug));
}

function splitAt(text: string, mark: string): string[] {
  const index = text.indexOf(mark);
  return index < 0 ? [text] : [text.slice(0, index), text.slice(index + 1)];
}
