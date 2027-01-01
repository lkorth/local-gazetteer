import type { GazetteerConfig, Photo } from '@local-gazetteer/core';
import {
  DEFAULT_PRIVACY_PAGE_LABEL,
  DEFAULT_WRITING_GUIDE_LABEL,
  NEW_TAB_WORDS,
  routesFor,
} from '@local-gazetteer/core';
import type { AssetManifest, RenderContext, VocabularyContext } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { licenseLink } from './links.js';
import { previewTags } from './main-photo.js';
import type { StructuredData } from './structured-data.js';
import { structuredDataScript } from './structured-data.js';

/** The page that starts a new page: its path, and its heading, which its links show too. */
export const ADD_PAGE_PATH = '/edit';
export const ADD_PAGE_TITLE = 'Add a page';

export interface LayoutInput {
  /** Page title without the site name. Omit on the home page. */
  title?: string;
  /**
   * For search engines and link previews. Without one, the description of the site stands in. Null
   * leaves the description out, for a page about which the site has nothing to say.
   */
  description?: string | null;
  /** The main photo, if everyone may see it. The link preview then shows it. */
  mainPhoto?: Photo | undefined;
  /** Path of this page, used for the canonical URL. */
  path: string;
  body: RawHtml;
  /** Extra body class for page-specific styles. */
  bodyClass?: string;
  /** Asks search engines to skip the page. For dynamic pages such as the editor. */
  noindex?: boolean;
  /** The answer for an address that has no page, so there is nothing to make a preview of. */
  notFound?: boolean;
  /** Scripts to load after the reader script, which every page loads. */
  scripts?: readonly string[];
  /** What the page is about, for search engines. */
  structuredData?: StructuredData;
  /** Whether the navigation links to the areas. The default comes from `ctx`. */
  showAreas?: boolean;
}

/**
 * The document shell shared by every page. The output is the same for every reader. Every
 * page loads the reader script, a module that adds features to HTML that already works
 * without it (decision 0009). No script runs inline.
 *
 * The header is the same for a reader who is signed in or not, because a reading page cannot
 * know who reads it. Account links live on the account page at `/account` instead. The search
 * page leaves out the search box of the header, because it has one of its own.
 *
 * The reader script needs the language and the time zone of the site for its relative times. A
 * time that says when something happened has the attribute `data-relative`, and the exact date
 * as its text, because templates never read the clock. The date of an event never has it.
 *
 * `main` can take the focus, so that the skip link moves a screen reader and not only the page.
 */
export function renderLayout(ctx: RenderContext, input: LayoutInput): string {
  const { site, labels } = ctx.config;
  // `page` marks the page itself. In the navigation, `true` marks the part of the site that holds
  // it. The links in the footer lead to single pages, which hold no others.
  const pageLink = (href: string, label: string) =>
    href === input.path
      ? html`<a href="${href}" aria-current="page">${label}</a>`
      : html`<a href="${href}">${label}</a>`;
  const navLink = (href: string, label: string) =>
    input.path.startsWith(`${href}/`)
      ? html`<a href="${href}" aria-current="true">${label}</a>`
      : pageLink(href, label);
  const scripts = [ctx.assets.readerScript, ...(input.scripts ?? [])].filter((src): src is string =>
    Boolean(src),
  );
  const fullTitle = input.title ? `${input.title} · ${site.name}` : site.name;
  const description =
    input.description === null ? undefined : (input.description ?? site.description);
  const { icons, themeColor } = ctx.assets;
  const namedPages = [writingGuide(ctx.config), privacyPage(ctx.config)];
  const license = licenseLink(ctx);
  const footerText =
    site.footerText ??
    `${site.name} is written by people who live in ${ctx.config.locality.label}.`;
  return `<!doctype html>\n${html`<html lang="${site.language}" data-time-zone="${site.timeZone}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${fullTitle}</title>
${description ? html`<meta name="description" content="${description}">` : ''}
<meta name="robots" content="${input.noindex ? 'noindex' : 'max-image-preview:large'}">
<link rel="canonical" href="${site.origin}${input.path}">
${
  input.noindex || input.notFound
    ? ''
    : previewTags(
        ctx,
        { title: input.title ?? site.name, description, path: input.path },
        input.mainPhoto,
      )
}${
    icons
      ? html`<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="${icons.svg}" type="image/svg+xml">
<link rel="apple-touch-icon" href="${icons.appleTouch}">\n`
      : ''
  }${(['light', 'dark'] as const).map((mode) => themeColorTag(mode, themeColor?.[mode]))}${ctx.assets.stylesheets.map((href) => html`<link rel="stylesheet" href="${href}">`)}
${input.structuredData ? structuredDataScript(input.structuredData) : ''}${scripts.map((src) => html`<script type="module" src="${src}"></script>\n`)}</head>
<body class="${input.bodyClass ?? ''}">
<a class="skip-link" href="#main">Skip to content</a>
<header class="site-header">
<a class="site-name" href="/">${siteName(site.name, ctx.assets.logo)}</a>
${input.path === '/search' ? '' : SITE_SEARCH}<nav aria-label="Site">
${(input.showAreas ?? showsAreas(ctx)) ? navLink(routesFor(ctx.config).targetPath({ kind: 'area-index' }), labels.areasMenu ?? labels.areas) : ''}
${navLink('/types', 'Places')}
${navLink('/recent', 'Recent')}
${navLink('/account', 'Account')}
</nav>
</header>
<main id="main" tabindex="-1">
${input.body}
</main>
<footer class="site-footer">
${footerText === false ? '' : html`<p>${footerText}</p>\n`}${license ? html`<p>Text is available under ${license}.</p>` : ''}
<p class="footer-links">${pageLink(ADD_PAGE_PATH, ADD_PAGE_TITLE)}${namedPages.map((page) => page && html` ${pageLink(page.path, page.label)}`)}</p>
</footer>
</body>
</html>`}\n`;
}

const SITE_SEARCH = html`<form class="site-search" role="search" aria-label="Site" action="/search" method="get">
<label class="visually-hidden" for="site-search">Search this site</label>
<input id="site-search" type="search" name="q" maxlength="200" placeholder="A place, a name, a street" data-suggest>
<button class="button-primary" type="submit">Search</button>
</form>
`;

/**
 * What the link to the home page shows. Next to the name as text, a logo says nothing more, so
 * its `alt` is empty. A logo that stands in place of the name has the name as its `alt`.
 */
export function siteName(name: string, logo: AssetManifest['logo']): RawHtml | string {
  if (!logo) return name;
  const img = html`<img class="site-logo" src="${logo.src}" alt="${logo.replacesName ? name : ''}" width="${logo.width}" height="${logo.height}">`;
  const picture = logo.dark
    ? html`<picture><source media="(prefers-color-scheme: dark)" srcset="${logo.dark}">${img}</picture>`
    : img;
  return logo.replacesName ? picture : html`${picture} <span>${name}</span>`;
}

/** A page that the configuration names: where the links to it lead, and what they say. */
export interface NamedPage {
  path: string;
  label: string;
}

/** The writing guide, if the site has one. */
export const writingGuide = (config: GazetteerConfig): NamedPage | null =>
  namedPage(config, config.site.writingGuide, DEFAULT_WRITING_GUIDE_LABEL);

/** The privacy page, if the site has one. */
export const privacyPage = (config: GazetteerConfig): NamedPage | null =>
  namedPage(config, config.site.privacyPage, DEFAULT_PRIVACY_PAGE_LABEL);

function namedPage(
  config: GazetteerConfig,
  page: { slug: string; label?: string } | undefined,
  defaultLabel: string,
): NamedPage | null {
  return page
    ? { path: routesFor(config).pagePath(page.slug), label: page.label ?? defaultLabel }
    : null;
}

/**
 * The link to the privacy page for a form where someone gives their email address or their name. It
 * opens a new tab, so that the form keeps what they typed.
 */
export function privacyHint(config: GazetteerConfig): RawHtml | '' {
  const page = privacyPage(config);
  return page
    ? html`<p class="hint"><a class="entry-link" href="${page.path}" target="_blank">${page.label}<span class="visually-hidden"> ${NEW_TAB_WORDS}</span></a></p>\n`
    : '';
}

/** The color of the browser's own bars in one mode. Nothing without a color. */
function themeColorTag(mode: 'light' | 'dark', color: string | undefined): RawHtml | '' {
  return color
    ? html`<meta name="theme-color" content="${color}" media="(prefers-color-scheme: ${mode})">\n`
    : '';
}

/**
 * A page rendered with the vocabulary leaves the areas out of the navigation when the site
 * has none. A dynamic page with no vocabulary shows the link, and the area index then says
 * that there are no areas yet. The search page and the editor know the areas, and pass
 * `showAreas`.
 */
function showsAreas(ctx: RenderContext): boolean {
  return 'vocabulary' in ctx ? (ctx as VocabularyContext).vocabulary.areas.length > 0 : true;
}
