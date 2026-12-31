import type { Photo, PhotoChanges, PhotoDetail } from '@local-gazetteer/core';
import { changedDetails } from '@local-gazetteer/core';
import type { RenderContext } from './context.js';
import type { HtmlValue, RawHtml } from './html.js';
import { html } from './html.js';
import { externalLink } from './links.js';

/** The link names the site that it leads to, because anyone who can upload can choose the address. */
export const sourceLink = (ctx: RenderContext, url: string): RawHtml =>
  externalLink(ctx, url, `View the original on ${new URL(url).host}`, { isFromUser: true });

const LABELS: Record<PhotoDetail, string> = {
  description: 'What it shows',
  caption: 'Caption',
  author: 'Made by',
  license: 'License or permission',
  licenseUrl: 'Web address of the license',
  sourceUrl: 'Source',
};

/** What a correction changes, with the old and the new value of each detail. */
export function photoDifferences(ctx: RenderContext, photo: Photo, changes: PhotoChanges): RawHtml {
  const show = (name: PhotoDetail, value: string | null): HtmlValue => {
    if (name === 'author') return value ?? `${photo.uploaderName}, who uploaded it`;
    if (!value) return 'Nothing';
    if (name === 'sourceUrl') return sourceLink(ctx, value);
    return name === 'licenseUrl'
      ? externalLink(ctx, value, `View the license on ${new URL(value).host}`, { isFromUser: true })
      : value;
  };
  return html`<dl class="account-facts">
${changedDetails(photo, changes).map(
  (name) => html`<div><dt>${LABELS[name]}</dt>
<dd>Now: ${show(name, photo[name])}</dd>
<dd>New: ${show(name, changes[name] ?? null)}</dd></div>
`,
)}</dl>`;
}
