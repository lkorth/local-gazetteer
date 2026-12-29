import { describe, expect, it } from 'vitest';
import {
  claimedSearchEngines,
  crawlerRanges,
  isInRanges,
  parseIpRange,
  robotsTxt,
} from '../src/index.js';

describe('claimedSearchEngines', () => {
  it.each([
    ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', ['google']],
    ['Googlebot-Image/1.0', ['google']],
    ['Mozilla/5.0 (compatible; Google-InspectionTool/1.0;)', ['google']],
    ['Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)', ['bing']],
    ['DuckDuckBot/1.1; (+http://duckduckgo.com/duckduckbot.html)', ['duckduckgo']],
    ['Mozilla/5.0 Safari/600 (Applebot/0.1; +http://www.apple.com/go/applebot)', ['apple']],
    ['Applebot/0.1 (like Googlebot/2.1)', ['google', 'apple']],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', []],
    ['', []],
  ])('%s', (agent, expected) => {
    expect(claimedSearchEngines(agent)).toEqual(expected);
  });
});

describe('isInRanges', () => {
  it.each<[string, string, boolean]>([
    ['192.0.2.0/24', '192.0.2.255', true],
    ['192.0.2.0/24', '192.0.3.0', false],
    ['192.0.2.160/27', '192.0.2.160', true],
    ['192.0.2.160/27', '192.0.2.191', true],
    ['192.0.2.160/27', '192.0.2.192', false],
    ['192.0.2.7/32', '192.0.2.7', true],
    ['192.0.2.7/32', '192.0.2.6', false],
    ['192.0.0.0/16', '192.0.255.1', true],
    ['2001:db8:10::/64', '2001:db8:10::1', true],
    ['2001:db8:10::/64', '2001:0DB8:0010:0:ffff::', true],
    ['2001:db8:10::/64', '2001:db8:10:1::', false],
    ['2001:db8:10:80::/57', '2001:db8:10:ff::1', true],
    ['2001:db8:10:80::/57', '2001:db8:10:7f::1', false],
    ['192.0.2.0/24', '2001:db8::1', false],
    ['2001:db8::/32', '192.0.2.1', false],
    ['192.0.2.0/24', '::ffff:192.0.2.7', true],
    ['192.0.2.0/24', '::ffff:c000:0207', true],
    ['192.0.2.0/24', '::ffff:198.51.100.7', false],
    ['192.0.2.0/24', '::192.0.2.7', false],
    // A list can't reach all of IPv4 this way.
    ['::ffff:0:0/96', '192.0.2.7', false],
    ['::ffff:0:0/96', '::ffff:192.0.2.7', false],
    ['192.0.2.0/24', '', false],
    ['192.0.2.0/24', '192.0.2', false],
    ['192.0.2.0/24', '192.0.2.1, 198.51.100.1', false],
  ])('%s has %s: %s', (range, address, expected) => {
    expect(isInRanges(address, [parseIpRange(range)!])).toBe(expected);
  });
});

describe('parseIpRange', () => {
  it.each(['192.0.2.0', '192.0.2.0/33', '2001:db8::/129', '/24', '192.0.2.0/', 'x/8', '::/0/0'])(
    'refuses %s',
    (text) => expect(parseIpRange(text)).toBeNull(),
  );
});

describe('crawlerRanges', () => {
  it('reads the form that the search engines share', () => {
    const file = {
      creationTime: '2026-12-29T15:56:11.000000',
      prefixes: [{ ipv6Prefix: '2001:db8:10::/64' }, { ipv4Prefix: '192.0.2.0/27' }],
    };
    expect(crawlerRanges(file)).toEqual(['2001:db8:10::/64', '192.0.2.0/27']);
  });

  it.each<[string, unknown]>([
    ['nothing', null],
    ['a text', 'x'],
    ['no list', {}],
    ['an empty list', { prefixes: [] }],
    ['an entry of another form', { prefixes: [{ ipv4Prefix: '192.0.2.0/24' }, { ip: 'x' }] }],
    ['an entry that is nothing', { prefixes: [null] }],
    ['a number', { prefixes: [{ ipv4Prefix: 7 }] }],
    ['the whole internet', { prefixes: [{ ipv4Prefix: '0.0.0.0/0' }] }],
    ['a network that is too wide', { prefixes: [{ ipv6Prefix: '2000::/8' }] }],
    ['too many', { prefixes: Array(10_001).fill({ ipv4Prefix: '192.0.2.0/24' }) }],
  ])('refuses %s', (_name, file) => {
    expect(crawlerRanges(file)).toBeNull();
  });
});

const ORIGIN = 'https://anytown.example';

describe('robotsTxt', () => {
  it('lets the named engines in and asks everyone else to stay away', () => {
    expect(robotsTxt(['google', 'bing'], ORIGIN)).toBe(`User-agent: Googlebot
User-agent: Google-InspectionTool
User-agent: Bingbot
Allow: /

User-agent: DuckDuckBot
User-agent: Applebot
User-agent: *
Disallow: /

Sitemap: https://anytown.example/sitemap.xml
`);
  });

  it('asks everyone to stay away if no engine is named', () => {
    const text = robotsTxt([], ORIGIN);
    expect(text).not.toContain('Allow: /');
    expect(text).toMatch(/User-agent: \*\nDisallow: \/\n$/);
    // Nobody may read the site, so no engine gets a list of its pages.
    expect(text).not.toContain('Sitemap');
  });

  it('names an engine once, however often the site does', () => {
    expect(robotsTxt(['bing', 'bing'], ORIGIN)).toBe(robotsTxt(['bing'], ORIGIN));
  });

  it('has no group without a crawler if all are named', () => {
    expect(robotsTxt(['google', 'bing', 'duckduckgo', 'apple'], ORIGIN)).toMatch(
      /Applebot\nAllow: \/\n\nUser-agent: \*\nDisallow: \/\n\nSitemap: /,
    );
  });
});
