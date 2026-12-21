import { routesFor } from '@local-gazetteer/core';
import type { RenderContext } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';

export interface LayoutInput {
  /** Page title without the site name. Omit on the home page. */
  title?: string;
  description?: string;
  /** Path of this page, used for the canonical URL. */
  path: string;
  body: RawHtml;
  /** Extra body class for page-specific styles. */
  bodyClass?: string;
}

/** The document shell shared by every page. Reading pages contain no scripts. */
export function renderLayout(ctx: RenderContext, input: LayoutInput): string {
  const { site, labels } = ctx.config;
  const fullTitle = input.title ? `${input.title} · ${site.name}` : site.name;
  const description = input.description ?? site.description;
  return `<!doctype html>\n${html`<html lang="${site.language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${fullTitle}</title>
${description ? html`<meta name="description" content="${description}">` : ''}
<link rel="canonical" href="${site.origin}${input.path}">
${ctx.assets.stylesheets.map((href) => html`<link rel="stylesheet" href="${href}">`)}
</head>
<body class="${input.bodyClass ?? ''}">
<a class="skip-link" href="#main">Skip to content</a>
<header class="site-header">
<a class="site-name" href="/">${site.name}</a>
<nav aria-label="Site">
${ctx.config.areas.length ? html`<a href="${routesFor(ctx.config).targetPath({ kind: 'area-index' })}">${labels.areas}</a>` : ''}
<a href="/types">Places</a>
<a href="/recent">Recent changes</a>
</nav>
</header>
<main id="main">
${input.body}
</main>
<footer class="site-footer">
<p>${site.name} is written by people who live in ${ctx.config.locality.label}.</p>
${site.contentLicense ? html`<p>Text is available under <a rel="license" href="${site.contentLicense.url}">${site.contentLicense.name}</a>.</p>` : ''}
</footer>
</body>
</html>`}\n`;
}
