import { SITEMAP_PATH } from './sitemap.js';

/**
 * The search engines that a site can name in `geoGate.searchEngines` (decision 0028). Each one
 * publishes the addresses of its crawler, because anyone can send the name of a crawler.
 */
export const SEARCH_ENGINES = {
  google: {
    /** What the crawler calls itself. The second one tests a page for Google Search Console. */
    agents: ['Googlebot', 'Google-InspectionTool'],
    ranges: 'https://developers.google.com/static/crawling/ipranges/common-crawlers.json',
  },
  bing: { agents: ['Bingbot'], ranges: 'https://www.bing.com/toolbox/bingbot.json' },
  duckduckgo: { agents: ['DuckDuckBot'], ranges: 'https://duckduckgo.com/duckduckbot.json' },
  apple: { agents: ['Applebot'], ranges: 'https://search.developer.apple.com/applebot.json' },
} as const satisfies Record<string, { agents: readonly string[]; ranges: string }>;

export type SearchEngine = keyof typeof SEARCH_ENGINES;

export function isSearchEngine(value: unknown): value is SearchEngine {
  return typeof value === 'string' && Object.hasOwn(SEARCH_ENGINES, value);
}

/**
 * The search engines that a user agent names. Some crawlers name another one too, to be treated
 * like it. A name proves nothing: see `isInRanges`.
 */
export function claimedSearchEngines(userAgent: string): SearchEngine[] {
  const text = userAgent.toLowerCase();
  return (Object.keys(SEARCH_ENGINES) as SearchEngine[]).filter((engine) =>
    SEARCH_ENGINES[engine].agents.some((agent) => text.includes(agent.toLowerCase())),
  );
}

/**
 * The robots.txt of a site that names its search engines: they may read everything, and every
 * other crawler is asked to stay away.
 *
 * The known engines that are not named have a group of their own. Applebot follows the rules for
 * Googlebot if it finds none for itself, so `*` would not reach it.
 *
 * With a named engine, it says where the sitemap of the site at `origin` is.
 */
export function robotsTxt(allowed: readonly SearchEngine[], origin: string): string {
  const agents = (engines: readonly SearchEngine[]) =>
    engines.flatMap((engine) => SEARCH_ENGINES[engine].agents.map((a) => `User-agent: ${a}`));
  const others = (Object.keys(SEARCH_ENGINES) as SearchEngine[]).filter(
    (engine) => !allowed.includes(engine),
  );
  const groups = [
    ...(allowed.length ? [[...agents([...new Set(allowed)]), 'Allow: /']] : []),
    [...agents(others), 'User-agent: *', 'Disallow: /'],
  ];
  const sitemap = allowed.length ? [[`Sitemap: ${origin}${SITEMAP_PATH}`]] : [];
  return `${[...groups, ...sitemap].map((lines) => lines.join('\n')).join('\n\n')}\n`;
}
