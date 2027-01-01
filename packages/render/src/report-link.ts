import type { ReportTarget } from '@local-gazetteer/core';
import { reportPath, reportersOf } from '@local-gazetteer/core';
import type { RenderContext } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';

/**
 * The link to the form for a report about this (decision 0041), or nothing on a site without reports.
 * `words` name what the link is for.
 */
export function reportLink(ctx: RenderContext, about: ReportTarget, words: string): RawHtml | '' {
  return reportersOf(ctx.config) === 'off'
    ? ''
    : html`<a href="${reportPath(about)}">Report this ${words}</a>`;
}
