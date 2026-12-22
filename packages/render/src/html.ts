/**
 * A tiny HTML template helper. Every interpolated value is escaped unless it is wrapped
 * in `raw()` or is the result of another `html` template. Use `raw()` only for HTML that
 * came out of the core sanitizer. The one exception is `structuredDataScript`.
 */

const RAW = Symbol('raw-html');

export interface RawHtml {
  readonly [RAW]: true;
  readonly value: string;
  toString(): string;
}

export type HtmlValue =
  string | number | boolean | null | undefined | RawHtml | readonly HtmlValue[];

export function raw(value: string): RawHtml {
  return { [RAW]: true, value, toString: () => value };
}

export function isRawHtml(value: unknown): value is RawHtml {
  return typeof value === 'object' && value !== null && RAW in value;
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

function renderValue(value: HtmlValue): string {
  if (value === null || value === undefined || value === false) return '';
  if (isRawHtml(value)) return value.value;
  if (Array.isArray(value)) return value.map(renderValue).join('');
  return escapeHtml(String(value));
}

export function html(strings: TemplateStringsArray, ...values: HtmlValue[]): RawHtml {
  let out = strings[0] ?? '';
  for (let i = 0; i < values.length; i++) out += renderValue(values[i]) + (strings[i + 1] ?? '');
  return raw(out);
}
