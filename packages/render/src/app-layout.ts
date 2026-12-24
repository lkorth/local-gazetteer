import type { RenderContext } from './context.js';
import type { RawHtml } from './html.js';
import { html, raw } from './html.js';
import { icon } from './icons.js';
import { renderLayout } from './layout.js';

/** What the templates of the dynamic pages share. See `app-pages.ts`. */

export interface AppContext extends RenderContext {
  /** The signed-in visitor, or null. */
  account: { displayName: string; canReview: boolean } | null;
  /** The session's token for forms that change state. Null when signed out. */
  csrfToken: string | null;
}

interface AppLayoutInput {
  title: string;
  path: string;
  body: RawHtml;
  bodyClass?: string;
  showAreas?: boolean;
  /** Scripts to load after the editor script. */
  scripts?: readonly string[];
}

export function appLayout(ctx: AppContext, input: AppLayoutInput): string {
  return renderLayout(ctx, {
    ...input,
    noindex: true,
    scripts: [
      ...(ctx.assets.editorScript ? [ctx.assets.editorScript] : []),
      ...(input.scripts ?? []),
    ],
    bodyClass: `app ${input.bodyClass ?? ''}`.trim(),
  });
}

export function csrfField(ctx: AppContext): RawHtml {
  return html`<input type="hidden" name="csrf" value="${ctx.csrfToken ?? ''}">`;
}

export function errorList(errors: readonly string[]): RawHtml | '' {
  if (errors.length === 0) return '';
  return html`<div class="notice notice--error" role="alert">
${icon('problem')}<p class="notice-title">${errors.length === 1 ? 'Please fix this problem:' : 'Please fix these problems:'}</p>
<ul>${errors.map((e) => html`<li>${e}</li>`)}</ul>
</div>`;
}

export function option(value: string, label: string, selected: string): RawHtml {
  return html`<option value="${value}"${value === selected ? raw(' selected') : ''}>${label}</option>`;
}
