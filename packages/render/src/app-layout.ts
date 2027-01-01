import { MAX_REASON_LENGTH } from '@local-gazetteer/core';
import type { RenderContext } from './context.js';
import type { RawHtml } from './html.js';
import { html, raw } from './html.js';
import { icon } from './icons.js';
import { renderLayout } from './layout.js';
import type { Moderation } from './moderation-menu.js';
import { moderationMenu } from './moderation-menu.js';

/** What the templates of the dynamic pages share. See `app-pages.ts`. */

export interface AppContext extends RenderContext {
  /** The signed-in visitor, or null. */
  account: { displayName: string; canReview: boolean } | null;
  /** The session's token for forms that change state. Null when signed out. */
  csrfToken: string | null;
  /** Gives the pages under `/admin` their menu. Left out on every other page. */
  moderation?: Moderation;
  /** What to know before filling in a form, above everything else on the page. Plain text. */
  notice?: string | undefined;
}

interface AppLayoutInput {
  title: string;
  path: string;
  body: RawHtml;
  bodyClass?: string;
  showAreas?: boolean;
  /** True for the answer to a form that has the address of another page in the menu. */
  belowMenuPage?: boolean;
  /** Scripts to load after the editor script. */
  scripts?: readonly string[];
}

export function appLayout(ctx: AppContext, input: AppLayoutInput): string {
  const body = ctx.notice
    ? html`<div class="notice"><p>${ctx.notice}</p></div>\n${input.body}`
    : input.body;
  return renderLayout(ctx, {
    ...input,
    body: ctx.moderation
      ? html`${moderationMenu(ctx, ctx.moderation, input.path, input.belowMenuPage)}${body}`
      : body,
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

/** A problem of a form, in the words that the page shows. */
export interface Problem {
  text: string;
  /**
   * The ids of the fields that it is about. The list links to the first one that the form has.
   * Empty for a problem with the whole form, such as a session that ended.
   */
  fields: readonly string[];
}

/**
 * Finds the field of each problem. `rules` has the fixed words of the problems of each field, by
 * the id of the field. A problem can quote a name that someone typed, so a rule starts at the
 * first word. The words come from core, and test/structure.test.ts checks that they still fit.
 */
export function tieProblems(
  errors: readonly string[],
  rules: Readonly<Record<string, RegExp>>,
): Problem[] {
  return errors.map((text) => ({
    text,
    fields: Object.keys(rules).filter((id) => rules[id]?.test(text)),
  }));
}

/**
 * Marks a message that answers a form, such as the list of its problems. It takes the focus when
 * the page opens, which works without a script. A screen reader then reads it, and Tab goes on
 * from there. A browser that cannot give it the focus still has an alert. A page can have only
 * one element that takes the focus.
 */
export const TAKES_FOCUS = html` role="alert" tabindex="-1" autofocus`;

/**
 * The problems of a form, above it. Each field names its own ones (`fieldState`). A form can
 * leave out a field, for example the tags of a page about a tag, so a problem links only to an
 * id that `form` has. Text cannot look like an id, because the templates escape its quotes.
 */
export function errorList(problems: readonly Problem[], form: RawHtml): RawHtml | '' {
  if (problems.length === 0) return '';
  const item = ({ text, fields }: Problem) => {
    const target = fields.find((id) => form.value.includes(` id="${id}"`));
    return target ? html`<a href="#${target}">${text}</a>` : text;
  };
  return html`<div class="notice notice--error"${TAKES_FOCUS}>
${icon('problem')}<p class="notice-title">${problems.length === 1 ? 'Please fix this problem:' : 'Please fix these problems:'}</p>
<ul>${problems.map((p, i) => html`<li id="${problemId(i)}">${item(p)}</li>`)}</ul>
</div>`;
}

const problemId = (index: number) => `problem-${index + 1}`;

/**
 * The attributes that tie a field to its hint and to its problems, so that a screen reader says
 * them with the field.
 */
export function fieldState(problems: readonly Problem[], id: string, hintId?: string): RawHtml {
  const mine = problems.flatMap((p, i) => (p.fields.includes(id) ? [problemId(i)] : []));
  const ids = [...(hintId ? [hintId] : []), ...mine].join(' ');
  return html`${ids ? html` aria-describedby="${ids}"` : ''}${mine.length ? html` aria-invalid="true"` : ''}`;
}

/**
 * The field for why someone changes an account or the rules of a page. `leaveOut` names what must not
 * be in it, because more people read the reason than what it is about.
 */
export function reasonField(
  id: string,
  value: string,
  problems: readonly Problem[],
  readers: 'admins' | 'moderators',
  leaveOut = 'Leave out private details.',
): RawHtml {
  return html`<div class="field">
<label for="${id}">Reason</label>
<p class="hint" id="${id}-hint">Other ${readers} see it, and it stays in the log. ${leaveOut}</p>
<textarea id="${id}" name="reason" rows="2" required maxlength="${MAX_REASON_LENGTH}"${fieldState(problems, id, `${id}-hint`)}>
${value}</textarea>
</div>`;
}

/** The problems with a reason, for `tieProblems`. The words come from `checkReason` in core. */
export const REASON_PROBLEMS = /^Give a reason |^Your reason must be /;

export function option(value: string, label: string, selected: string): RawHtml {
  return html`<option value="${value}"${value === selected ? raw(' selected') : ''}>${label}</option>`;
}
