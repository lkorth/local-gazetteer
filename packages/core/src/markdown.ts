import type { Element, Root as HastRoot } from 'hast';
import type { Schema } from 'hast-util-sanitize';
import type { Link, PhrasingContent, Root as MdastRoot, Text } from 'mdast';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { SKIP, visit } from 'unist-util-visit';
import { isValidPageSlug, slugify } from './slug.js';

export interface MarkdownOptions {
  /** The site's origin. Links to other origins get `rel="nofollow ugc noopener"`. */
  siteOrigin: string;
  /** Tells whether a page exists, so links to missing pages can be styled as "red links". */
  pageExists?: (slug: string) => boolean;
}

export interface RenderedMarkdown {
  /** Sanitized HTML. Safe to insert into a page without further escaping. */
  html: string;
  /** Slugs of pages this document links to, sorted and unique. Existing or not. */
  links: string[];
}

const WIKI_LINK = /\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/g;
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
 * twice would break footnote links.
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
  const pageExists = options.pageExists ?? (() => true);
  const origin = new URL(options.siteOrigin).origin;

  const html = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(() => (tree: MdastRoot) => transformWikiLinks(tree, pageExists))
    .use(remarkRehype, { allowDangerousHtml: false })
    .use(rehypeSanitize, SANITIZE_SCHEMA)
    // Runs on the final, sanitized tree, so it sees every link form Markdown allows
    // (inline, reference, autolink, wiki link) exactly as readers will.
    .use(() => (tree: HastRoot) => processLinksAndImages(tree, origin, links))
    .use(rehypeStringify)
    .processSync(markdown)
    .toString();

  return { html, links: [...links].sort() };
}

/** Turns `[[wiki links]]` in text nodes into link nodes. Shared with the search index. */
export function transformWikiLinks(tree: MdastRoot, pageExists: (slug: string) => boolean): void {
  visit(tree, (node, index, parent) => {
    if (node.type === 'link' || node.type === 'linkReference') return SKIP;
    if (node.type !== 'text' || !parent || index === undefined) return;

    const parts = splitWikiLinks(node, pageExists);
    if (parts.length === 1 && parts[0] === node) return;
    parent.children.splice(index, 1, ...(parts as typeof parent.children));
    return [SKIP, index + parts.length];
  });
}

function splitWikiLinks(node: Text, pageExists: (slug: string) => boolean): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  let last = 0;
  for (const match of node.value.matchAll(WIKI_LINK)) {
    const [whole, target = '', label] = match;
    const slug = slugify(target);
    if (!isValidPageSlug(slug)) continue;
    if (match.index > last) out.push({ type: 'text', value: node.value.slice(last, match.index) });
    const link: Link = {
      type: 'link',
      url: `/${slug}`,
      children: [{ type: 'text', value: label?.trim() || target.trim() }],
      data: {
        hProperties: {
          className: pageExists(slug) ? ['wikilink'] : ['wikilink', 'wikilink-missing'],
        },
      },
    };
    out.push(link);
    last = match.index + whole.length;
  }
  if (out.length === 0) return [node];
  if (last < node.value.length) out.push({ type: 'text', value: node.value.slice(last) });
  return out;
}

/**
 * - Records links to pages on this site, so backlinks and render planning see them.
 * - Marks links to other sites `nofollow ugc noopener`.
 * - Removes images from other sites. They would let anyone who can edit track every
 *   reader's IP address, and the remote image can change after review. The alt text stays.
 */
function processLinksAndImages(tree: HastRoot, origin: string, links: Set<string>): void {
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
