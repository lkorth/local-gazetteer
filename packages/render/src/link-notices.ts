import type { LinkWarning, PageLink } from '@local-gazetteer/core';
import { slugify, splitSection } from '@local-gazetteer/core';
import type { RawHtml } from './html.js';
import { html } from './html.js';

/** A page that a text links to and that nobody has written yet. */
export interface MissingLink {
  slug: string;
  /** The page that the author may have meant. */
  suggestion?: PageLink;
}

/** A link that leads nowhere, with the page that the author may have meant. */
export type PreviewLinkWarning = LinkWarning & { suggestion?: PageLink };

/** Links shown in each list. The server looks for a suggestion for as many. */
export const LINKS_IN_NOTICE = 20;

/** What the preview says about the links in the text. Nothing here stops a publish. */
export function linkNotices({
  missingLinks,
  linkWarnings,
}: {
  missingLinks: readonly MissingLink[];
  linkWarnings: readonly PreviewLinkWarning[];
}): RawHtml {
  return html`${
    missingLinks.length
      ? html`<div class="notice"><p>These pages don’t exist yet. That’s fine if you mean to start them. Otherwise, check the spelling.</p>
<ul>${missingLinks.slice(0, LINKS_IN_NOTICE).map(({ slug, suggestion }) => html`<li><code>${slug}</code>${didYouMean(suggestion)}</li>`)}${andMore(missingLinks)}</ul></div>\n`
      : ''
  }${
    linkWarnings.length
      ? html`<div class="notice"><p>These links don’t lead where you may expect. You can publish anyway.</p>
<ul>${linkWarnings.slice(0, LINKS_IN_NOTICE).map((warning) => html`<li><code>${warning.link}</code>: ${reason(warning)}${didYouMean(warning.suggestion)}</li>`)}${andMore(linkWarnings)}</ul></div>\n`
      : ''
  }`;
}

function andMore({ length }: readonly unknown[]): RawHtml | '' {
  const more = length - LINKS_IN_NOTICE;
  return more > 0 ? html`<li>and ${more.toLocaleString('en-US')} more</li>` : '';
}

function reason({ kind, instead }: LinkWarning): RawHtml | string {
  switch (kind) {
    case 'own':
      return instead
        ? html`The site uses this web address itself, so no page can have it. To link to what’s there, write <code>${instead}</code>.`
        : 'The site uses this web address itself, so there’s no page for readers.';
    case 'no-page':
      return 'There’s no page at this web address.';
    case 'no-entry':
      return 'The site has nothing with this name, so readers see plain text. Check the spelling.';
    case 'section':
      return 'The page has no section with this name. Check the words of the heading.';
  }
}

function didYouMean(page: PageLink | undefined): RawHtml | '' {
  if (!page) return '';
  // These characters mean something else inside of the brackets. A slash can name an entry.
  const isPlain =
    slugify(page.title) === page.slug &&
    !/[[\]|/]/.test(page.title) &&
    splitSection(page.title).section === undefined;
  const words = isPlain ? page.title : page.slug;
  return html` Did you mean “${page.title}”? To link to it, write <code>[[${words}]]</code>.`;
}
