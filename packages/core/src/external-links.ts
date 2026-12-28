/** What a link that opens in a new tab says, so that nobody is surprised by the tab. */
export const NEW_TAB_WORDS = '(opens in a new tab)';

/** True for a web page of another site. An address such as `mailto:` opens no page at all. */
export function isOtherSite(url: URL, siteOrigin: string): boolean {
  return /^https?:$/.test(url.protocol) && url.origin !== siteOrigin;
}
