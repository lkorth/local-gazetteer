import type { Element, Root as HastRoot } from 'hast';
import type { Schema } from 'hast-util-sanitize';
import type { Heading, Link, PhrasingContent, Root as MdastRoot, Text } from 'mdast';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { CONTINUE, EXIT, SKIP, visit } from 'unist-util-visit';
import { NEW_TAB_WORDS, isOtherSite } from './external-links.js';
import type { PhotoInText, PlacedPhotos } from './photo-text.js';
import { photoIdOfImage, photoLine, placePhotos } from './photo-text.js';
import {
  SECTION_ID_PREFIX,
  decoded,
  hasSectionWords,
  sectionId,
  sectionIds,
  sectionInHash,
  splitSection,
} from './section-links.js';
import {
  ENTRY_PREFIXES,
  RESERVED_SLUGS,
  isValidPageSlug,
  isValidSlug,
  parseEntrySlug,
  slugify,
} from './slug.js';

/** Where a wiki link to an entry leads, and the entry's name for the link text. */
export interface LinkedEntry {
  path: string;
  name: string;
}

export interface MarkdownOptions {
  /** The site's origin. Links to other origins get `rel="nofollow ugc noopener"` and a new tab. */
  siteOrigin: string;
  /** Tells whether a page exists, so links to missing pages can be styled as "red links". */
  pageExists?: (slug: string) => boolean;
  /**
   * Looks up the entry a wiki link such as `[[areas/old-town]]` names, by its storage slug.
   * A link to an unknown entry, or with no lookup, renders as its text with no link.
   */
  entry?: (storageSlug: string) => LinkedEntry | undefined;
  /**
   * What this reader sees of a photo that the text names, by its id. A photo that it doesn't know
   * shows nothing, and neither does any photo without this lookup.
   */
  photo?: (id: string) => PhotoInText | undefined;
  /** The id of the photo at the top of the page. The text leaves it out, so it shows only once. */
  mainPhoto?: string | null;
  /**
   * Starts the id of every section with `section-`. A page with a form, such as the editor, has many
   * ids of its own, and with this no heading can have one of them.
   */
  prefixSections?: boolean;
}

/** What `transformWikiLinks` needs to know about the site. */
export interface WikiLinkContext {
  pageExists: (slug: string) => boolean;
  entry?: (storageSlug: string) => LinkedEntry | undefined;
  /**
   * Called with the storage slug of every entry a link names, known or not. When the entry
   * joins the vocabulary, or comes back, the page needs a new render.
   */
  onEntryLink?: (storageSlug: string) => void;
  /** Called with the words of every wiki link whose address the engine uses itself. It stays text. */
  onReserved?: (target: string) => void;
}

export interface RenderedMarkdown {
  /** Sanitized HTML. Safe to insert into a page without further escaping. */
  html: string;
  /**
   * True if a reader sees anything of the document: words or an image. A comment, raw HTML or a
   * footnote that nothing refers to renders to nothing. The block for a photo that was removed
   * doesn't count, because it says nothing about the page.
   */
  hasText: boolean;
  /**
   * The first paragraph that has words, as plain text and cut at a word if it's long. Empty if
   * there is none. It describes a page without a summary to search engines and link previews.
   */
  excerpt: string;
  /** Slugs of the pages and entries this document links to, sorted and unique. Existing or not. */
  links: string[];
  /**
   * The addresses on this site that its links name, in its order and unique: the path and the
   * section, as in `/elm-park#history`, or only `#history` for a section of the page itself. The links
   * of footnotes are left out.
   */
  siteLinks: string[];
  /** The ids of its sections, in its order, without the prefix of `prefixSections`. */
  sections: string[];
  /** The full addresses of the links to other sites, in its order and unique. */
  externalLinks: string[];
  /** The words of the wiki links that stay text, because the engine uses their address itself. */
  unlinked: string[];
  /** Ids of the photos that this document names, in its order and unique. Existing or not. */
  photos: string[];
  /** The addresses of photos in this document that show nothing to this reader. */
  missingPhotos: string[];
}

const FOOTNOTE_LABEL = 'References';
const WIKI_LINK = /\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/g;
const ENTRY_TARGET = new RegExp(`^\\s*(${ENTRY_PREFIXES.join('|')})\\s*/([^/]+)$`, 'i');
const INTERNAL_HREF = /^\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/;

const defaultAnchorAttributes = (defaultSchema.attributes?.a ?? []).filter(
  (attribute) => !(Array.isArray(attribute) && attribute[0] === 'className'),
);

/**
 * The only allowlist for user-written HTML. Raw HTML in Markdown is never passed through:
 * remark-rehype drops it before this schema runs. The schema then removes anything else
 * that is not explicitly allowed.
 *
 * `clobberPrefix` is empty because remark-rehype already prefixes every id it generates
 * (footnotes) with `user-content-`, and users cannot write ids any other way. Prefixing
 * twice would break footnote links. The ids of sections come after this schema, and
 * `sectionId` keeps them apart from the ids of the page (decision 0039).
 */
export const SANITIZE_SCHEMA: Schema = {
  ...defaultSchema,
  clobberPrefix: '',
  attributes: {
    ...defaultSchema.attributes,
    a: [
      ...defaultAnchorAttributes,
      ['className', 'data-footnote-backref', 'wikilink', 'wikilink-missing'],
    ],
  },
};

/** Converts user Markdown to sanitized HTML. All Markdown rendering goes through here. */
export function renderMarkdown(markdown: string, options: MarkdownOptions): RenderedMarkdown {
  const links = new Set<string>();
  const siteLinks = new Set<string>();
  const externalLinks = new Set<string>();
  const unlinked = new Set<string>();
  const context: WikiLinkContext = {
    pageExists: options.pageExists ?? (() => true),
    onEntryLink: (slug) => links.add(slug),
    onReserved: (target) => unlinked.add(target),
    ...(options.entry ? { entry: options.entry } : {}),
  };
  const origin = new URL(options.siteOrigin).origin;
  const sections = new Set<string>();
  const sectionPrefix = options.prefixSections ? SECTION_ID_PREFIX : '';
  let hasText = false;
  let excerpt = '';
  let photos: PlacedPhotos = { ids: [], missing: [] };

  const html = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(() => (tree: MdastRoot) => transformWikiLinks(tree, context))
    .use(() => lowerHeadings)
    .use(() => (tree: MdastRoot) => {
      excerpt = firstWords(tree);
    })
    // The editor calls them references too, and most of them name a source.
    .use(remarkRehype, { allowDangerousHtml: false, footnoteLabel: FOOTNOTE_LABEL })
    .use(rehypeSanitize, SANITIZE_SCHEMA)
    // Before the photos and the links, which add words that the author did not write.
    .use(() => (tree: HastRoot) => addSectionIds(tree, origin, sections, sectionPrefix))
    // Runs on the final, sanitized tree, so it sees every link form Markdown allows
    // (inline, reference, autolink, wiki link) exactly as readers will.
    .use(() => (tree: HastRoot) => {
      processLinksAndImages(tree, origin, links, siteLinks, {
        ids: sections,
        prefix: sectionPrefix,
      });
    })
    .use(() => (tree: HastRoot) => {
      photos = placePhotos(tree, origin, options.photo ?? (() => undefined), options.mainPhoto);
    })
    // After the photos, because a photo in a link makes two links of it.
    .use(() => (tree: HastRoot) => markExternalLinks(tree, origin, externalLinks))
    .use(() => (tree: HastRoot) => {
      hasText = showsText(tree);
    })
    .use(() => makeScrollable)
    .use(rehypeStringify)
    .processSync(markdown)
    .toString();

  return {
    html,
    hasText,
    excerpt,
    links: [...links].sort(),
    siteLinks: [...siteLinks],
    sections: [...sections],
    externalLinks: [...externalLinks],
    unlinked: [...unlinked],
    photos: photos.ids,
    missingPhotos: photos.missing,
  };
}

/** Longer than this, search engines cut a description anyway. */
const MAX_EXCERPT = 160;

/**
 * Only paragraphs of the text itself, not of a list, a quote or a footnote. Images, footnote marks
 * and raw HTML leave no words.
 */
function firstWords(tree: MdastRoot): string {
  for (const block of tree.children) {
    if (block.type !== 'paragraph') continue;
    let words = '';
    visit(block, (node) => {
      if (node.type === 'text' || node.type === 'inlineCode') words += node.value;
      if (node.type === 'break') words += ' ';
    });
    words = words.replace(/\s+/g, ' ').trim();
    if (!words) continue;
    if (words.length <= MAX_EXCERPT) return words;
    const cut = words.slice(0, MAX_EXCERPT);
    const space = cut.lastIndexOf(' ');
    // Without a space, as in a text with no spaces between words, no half of a character stays.
    return `${space > 0 ? cut.slice(0, space) : cut.replace(/[\uD800-\uDBFF]$/, '')}…`;
  }
  return '';
}

/** The ids of the photos that a text names. */
export function photosNamedIn(markdown: string, siteOrigin: string): string[] {
  return renderMarkdown(markdown, { siteOrigin }).photos;
}

/** The photos with these ids as they look in a text, without the text around them. */
export function renderPhotos(ids: readonly string[], options: MarkdownOptions): string {
  return renderMarkdown(ids.map((id) => photoLine({ id, description: '' })).join('\n\n'), options)
    .html;
}

/** Turns `[[wiki links]]` in text nodes into link nodes. Shared with the search index. */
export function transformWikiLinks(tree: MdastRoot, context: WikiLinkContext): void {
  visit(tree, (node, index, parent) => {
    if (node.type === 'link' || node.type === 'linkReference') return SKIP;
    if (node.type !== 'text' || !parent || index === undefined) return;

    const parts = splitWikiLinks(node, context);
    if (parts.length === 1 && parts[0] === node) return;
    parent.children.splice(index, 1, ...(parts as typeof parent.children));
    return [SKIP, index + parts.length];
  });
}

function splitWikiLinks(node: Text, context: WikiLinkContext): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  let last = 0;
  for (const match of node.value.matchAll(WIKI_LINK)) {
    const [whole, target = '', label] = match;
    const part = wikiLinkPart(target, label?.trim(), context);
    if (!part) continue;
    if (match.index > last) out.push({ type: 'text', value: node.value.slice(last, match.index) });
    out.push(part);
    last = match.index + whole.length;
  }
  if (out.length === 0) return [node];
  if (last < node.value.length) out.push({ type: 'text', value: node.value.slice(last) });
  return out;
}

/**
 * One wiki link as a node. A target with an entry prefix, such as `areas/old-town`, names an
 * entry. Any other target names an ordinary page (decision 0010), and both can go on with a
 * section. Null leaves the text as is.
 */
function wikiLinkPart(
  target: string,
  label: string | undefined,
  context: WikiLinkContext,
): PhrasingContent | null {
  const { page, section } = splitSection(target);
  const hash = section === undefined ? '' : `#${encodeURIComponent(sectionId(section))}`;
  const named = (name: string) => label || (section === undefined ? name : `${name}: ${section}`);
  if (!page && section !== undefined) return wikiLink(hash, label || section, true);
  const prefixed = ENTRY_TARGET.exec(page);
  if (prefixed) {
    const storageSlug = `${(prefixed[1] ?? '').toLowerCase()}/${slugify(prefixed[2] ?? '')}`;
    if (!parseEntrySlug(storageSlug)) return null;
    context.onEntryLink?.(storageSlug);
    const entry = context.entry?.(storageSlug);
    if (!entry) return { type: 'text', value: named(page) };
    return wikiLink(entry.path + hash, named(entry.name), true);
  }
  const slug = slugify(page);
  if (!isValidPageSlug(slug)) {
    if (RESERVED_SLUGS.has(slug)) context.onReserved?.(page);
    return null;
  }
  return wikiLink(`/${slug}${hash}`, named(page), context.pageExists(slug));
}

function wikiLink(url: string, text: string, exists: boolean): Link {
  return {
    type: 'link',
    url,
    children: [{ type: 'text', value: text }],
    data: {
      hProperties: { className: exists ? ['wikilink'] : ['wikilink', 'wikilink-missing'] },
    },
  };
}

/**
 * Gives each heading an id from its words, so a link can lead to it, and adds the ids to `found`. A
 * heading that shows no words gets none. The list of references counts as the last section, because
 * its heading looks like the others.
 */
function addSectionIds(tree: HastRoot, origin: string, found: Set<string>, prefix: string): void {
  const headings: { element: Element; words: string }[] = [];
  visit(tree, 'element', (node: Element) => {
    if (node.tagName === 'section' && 'dataFootnotes' in node.properties)
      headings.push({ element: node, words: FOOTNOTE_LABEL });
    // The heading of the references has an id, which the marks in the text refer to.
    if (!/^h[1-6]$/.test(node.tagName) || node.properties.id !== undefined) return;
    const words = wordsIn(node, origin);
    if (hasSectionWords(words)) headings.push({ element: node, words });
  });
  for (const [i, id] of sectionIds(headings.map(({ words }) => words)).entries()) {
    found.add(id);
    const element = headings[i]?.element;
    if (element) element.properties.id = prefix + id;
  }
}

/**
 * The words of a heading as its author wrote them, without the numbers of footnotes. A photo of this
 * site has none, because `placePhotos` moves it out of the heading.
 */
function wordsIn(node: Element, origin: string): string {
  return node.children
    .map((child) => {
      if (child.type === 'text') return child.value;
      if (child.type !== 'element' || isFootnoteLink(child)) return '';
      if (child.tagName !== 'img') return wordsIn(child, origin);
      const src = parseUrl(child.properties.src, origin);
      const isPhoto = src?.origin === origin && photoIdOfImage(src.pathname) !== undefined;
      return isPhoto ? '' : String(child.properties.alt ?? '');
    })
    .join('');
}

/**
 * - Records links to pages on this site, so backlinks and render planning see them, and every
 *   address on this site, so the preview can check it.
 * - Writes the section in a link the way that the heading has it, so `#Early History` works too.
 * - Marks links to other sites `nofollow ugc noopener`.
 * - Removes images from other sites. They would let anyone who can edit track every
 *   reader's IP address, and the remote image can change after review. The alt text stays.
 */
function processLinksAndImages(
  tree: HastRoot,
  origin: string,
  links: Set<string>,
  siteLinks: Set<string>,
  own: { ids: ReadonlySet<string>; prefix: string },
): void {
  visit(tree, 'element', (node: Element, index, parent) => {
    if (node.tagName === 'img' && parent && index !== undefined) {
      const src = parseUrl(node.properties.src, origin);
      if (src?.origin === origin) return;
      const alt = typeof node.properties.alt === 'string' ? node.properties.alt : '';
      parent.children.splice(index, 1, ...(alt ? [{ type: 'text' as const, value: alt }] : []));
      return [SKIP, index];
    }
    if (node.tagName !== 'a') return;
    const url = parseUrl(node.properties.href, origin);
    if (!url) return;
    if (url.origin !== origin) {
      node.properties.rel = ['nofollow', 'ugc', 'noopener'];
      return;
    }
    const slug = INTERNAL_HREF.exec(url.pathname)?.[1];
    if (slug && isValidPageSlug(slug)) links.add(slug);
    if (isFootnoteLink(node)) return;
    const isOwn = String(node.properties.href).startsWith('#');
    const section = sectionInHash(url.hash);
    const id = section === null ? '' : sectionId(section);
    if (id && (isOwn ? own.ids.has(id) : showsPageText(url.pathname))) {
      url.hash = id;
      const path = isOwn ? '' : String(node.properties.href).replace(/#.*$/s, '');
      node.properties.href = `${path}#${encodeURIComponent((isOwn ? own.prefix : '') + id)}`;
    }
    siteLinks.add(`${isOwn ? '' : url.pathname}${decoded(url.hash)}`);
  });
}

/** True for the address of a page or of the list of an entry, which shows a text above it. */
function showsPageText(path: string): boolean {
  const [, first = '', second] = /^\/([^/]+)(?:\/([^/]+))?\/?$/.exec(path) ?? [];
  if (second === undefined) return isValidPageSlug(first);
  const isList = (ENTRY_PREFIXES as readonly string[]).includes(first) || isValidPageSlug(first);
  return isList && isValidSlug(second);
}

/** True for a link that the parser made for a footnote. No author can write its attributes. */
const isFootnoteLink = ({ properties }: Element) =>
  'dataFootnoteRef' in properties || 'dataFootnoteBackref' in properties;

/**
 * Whether the final tree has words or an image. Hidden words for screen readers and the words in
 * place of a photo don't count.
 */
function showsText(tree: HastRoot): boolean {
  let found = false;
  visit(tree, (node) => {
    if (node.type === 'element') {
      const { className } = node.properties;
      const isHidden = (name: string | number) =>
        name === 'visually-hidden' || name === 'photo-removed';
      if (Array.isArray(className) && className.some(isHidden)) return SKIP;
    }
    found =
      (node.type === 'element' && node.tagName === 'img') ||
      (node.type === 'text' && /\S/.test(node.value));
    return found ? EXIT : CONTINUE;
  });
  return found;
}

/**
 * Opens links to other sites in a new tab, and adds their addresses to `found`. A link says that it
 * does so in the same way as `externalLink` in the templates.
 */
function markExternalLinks(tree: HastRoot, origin: string, found: Set<string>): void {
  visit(tree, 'element', (node: Element) => {
    const url = node.tagName === 'a' ? parseUrl(node.properties.href, origin) : null;
    if (!url || !isOtherSite(url, origin)) return;
    found.add(url.href);
    openInNewTab(node);
  });
}

function openInNewTab(link: Element): void {
  Object.assign(link.properties, { className: ['external-link'], target: '_blank' });
  link.children.push({
    type: 'element',
    tagName: 'span',
    properties: { className: ['visually-hidden'] },
    children: [{ type: 'text', value: ` ${NEW_TAB_WORDS}` }],
  });
}

/**
 * The title of the page is its only main heading. A text that starts with a main heading of its
 * own gets all its headings one level lower. In any other text, only a main heading does, for
 * example one in a quote, so the other sections keep their level. The headings in footnotes
 * stay too, because they come below the heading of the list of footnotes.
 *
 * Neither rule can skip a level that the author did not skip.
 */
function lowerHeadings(tree: MdastRoot): void {
  const headings: Heading[] = [];
  visit(tree, (node) => {
    if (node.type === 'footnoteDefinition') return SKIP;
    if (node.type === 'heading') headings.push(node);
    return CONTINUE;
  });
  const first = headings[0];
  if (first?.depth === 1 && tree.children.includes(first))
    for (const heading of headings)
      heading.depth = Math.min(heading.depth + 1, 6) as typeof heading.depth;
  visit(tree, 'heading', (heading) => {
    if (heading.depth === 1) heading.depth = 2;
  });
}

/**
 * Puts each table in a box that scrolls sideways, so a wide table never makes the page wider
 * than a phone. The box is an element of its own, because a table that scrolls by itself needs
 * `display: block`, and some screen readers then stop announcing it as a table. The box, and
 * code, which scrolls too, take the focus, because not every browser scrolls them with the
 * keyboard otherwise. The reader script takes the focus from one that doesn't scroll.
 */
function makeScrollable(tree: HastRoot): void {
  const scrollBox = (ariaLabel: string) => ({ role: 'group', ariaLabel, tabIndex: 0 });
  visit(tree, 'element', (node: Element, index, parent) => {
    if (node.tagName === 'pre') Object.assign(node.properties, scrollBox('Code'));
    if (node.tagName !== 'table' || !parent || index === undefined) return;
    parent.children[index] = {
      type: 'element',
      tagName: 'div',
      properties: { className: ['table-scroll'], ...scrollBox('Table') },
      children: [node],
    };
    return [SKIP, index + 1];
  });
}

function parseUrl(value: unknown, origin: string): URL | null {
  if (typeof value !== 'string') return null;
  try {
    return new URL(value, origin);
  } catch {
    return null;
  }
}
