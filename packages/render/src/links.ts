import { NEW_TAB_WORDS, isOtherSite } from '@local-gazetteer/core';
import type { RenderContext } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';

/**
 * A link whose address can be on another site. If it is, it opens in a new tab, and it says so
 * with an arrow from the theme and with words for screen readers. `renderMarkdown` in core
 * writes the same markup for the links in a text.
 *
 * With `isFromUser`, someone with an account chose the address, so search engines should not count
 * the link for another site. Links in a text say the same.
 */
export function externalLink(
  { config }: RenderContext,
  href: string,
  text: string,
  {
    rel = '',
    attributes = '',
    isFromUser = false,
  }: { rel?: string; attributes?: RawHtml | ''; isFromUser?: boolean } = {},
): RawHtml {
  const { origin } = new URL(config.site.origin);
  if (!isOtherSite(new URL(href, origin), origin))
    return html`<a href="${href}"${rel ? html` rel="${rel}"` : ''}${attributes}>${text}</a>`;
  const words = [rel, isFromUser ? 'nofollow ugc' : '', 'noopener'].filter(Boolean).join(' ');
  return html`<a href="${href}" rel="${words}" class="external-link" target="_blank"${attributes}>${text}<span class="visually-hidden"> ${NEW_TAB_WORDS}</span></a>`;
}

/** The license of the text of the site. Null if the site names none. */
export function licenseLink(ctx: RenderContext): RawHtml | null {
  const license = ctx.config.site.contentLicense;
  return license ? externalLink(ctx, license.url, license.name, { rel: 'license' }) : null;
}
