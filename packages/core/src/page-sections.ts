import type { Nodes, Root } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { GazetteerConfig } from './config.js';
import { splitFrontmatter } from './frontmatter.js';
import type { LinkedEntry } from './markdown.js';
import { transformWikiLinks } from './markdown.js';
import { oneLine } from './one-line.js';
import { linkedEntries, routesFor } from './routes.js';
import type { Vocabulary } from './vocabulary.js';

/** The longest heading that a question can keep. The rest of a longer one is cut off. */
export const MAX_SECTION_LENGTH = 200;

/**
 * The headings of a page body, as readers see them and in their order. A heading that comes twice is
 * here once, and one in a quote or a list starts no section of the page. `entry` finds the names of
 * the entries that a heading links to, as for `renderMarkdown`.
 */
export function pageSections(
  markdown: string,
  entry?: (storageSlug: string) => LinkedEntry | undefined,
): string[] {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(
      () => (tree: Root) =>
        transformWikiLinks(tree, { pageExists: () => true, ...(entry ? { entry } : {}) }),
    );
  const tree = processor.runSync(processor.parse(markdown)) as Root;
  const headings = tree.children.flatMap((node) =>
    node.type === 'heading' ? [oneLine(textIn(node)).slice(0, MAX_SECTION_LENGTH).trim()] : [],
  );
  return [...new Set(headings)].filter((heading) => heading !== '');
}

/** The headings of a page, from its whole source with the frontmatter. */
export const sectionsOfSource = (
  source: string,
  config: GazetteerConfig,
  vocabulary: Vocabulary,
): string[] =>
  pageSections(
    splitFrontmatter(source)?.body ?? source,
    linkedEntries(routesFor(config), vocabulary),
  );

function textIn(node: Nodes): string {
  if (node.type === 'text' || node.type === 'inlineCode') return node.value;
  if (node.type === 'break') return ' ';
  return 'children' in node ? node.children.map(textIn).join('') : '';
}
