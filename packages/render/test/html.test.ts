import { describe, expect, it } from 'vitest';
import { escapeHtml, html, isRawHtml, raw } from '../src/index.js';

describe('html', () => {
  it('escapes interpolated strings', () => {
    expect(html`<p title="${'"><script>'}">${'<b>&</b>'}</p>`.value).toBe(
      '<p title="&quot;&gt;&lt;script&gt;">&lt;b&gt;&amp;&lt;/b&gt;</p>',
    );
  });

  it('passes raw and nested templates through unescaped', () => {
    const inner = html`<b>${'x'}</b>`;
    expect(html`<p>${inner}${raw('<i>y</i>')}</p>`.value).toBe('<p><b>x</b><i>y</i></p>');
  });

  it('flattens arrays and drops null, undefined and false', () => {
    expect(html`${['a', html`<br>`, null, undefined, false, 0, true]}`.value).toBe('a<br>0true');
  });

  it('escapes single quotes', () => {
    expect(escapeHtml("it's")).toBe('it&#39;s');
  });

  it('identifies raw values and converts them to strings', () => {
    expect(isRawHtml(raw('x'))).toBe(true);
    expect(isRawHtml('x')).toBe(false);
    expect(isRawHtml(null)).toBe(false);
    expect(String(raw('<x>'))).toBe('<x>');
  });
});
