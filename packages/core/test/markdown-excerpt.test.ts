import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/index.js';

const excerpt = (text: string) =>
  renderMarkdown(text, { siteOrigin: 'https://anytown.example' }).excerpt;

describe('the excerpt of a text', () => {
  it('is the first paragraph with words, as plain text', () => {
    const text = `## History

![A wall](/media/abc)

It **began** at the [[old-mill|mill]],\\
by the \`river\`.[^1] <b></b>

Later words.

[^1]: A source.`;
    expect(excerpt(text)).toBe('It began at the mill, by the river.');
  });

  it('is cut at a word if the paragraph is long', () => {
    expect(excerpt('word '.repeat(60))).toBe(`${'word '.repeat(32).trim()}…`);
    expect(excerpt(`${'a'.repeat(159)}😀 and more`)).toBe(`${'a'.repeat(159)}…`);
  });

  it('is empty without a paragraph of words', () => {
    for (const text of ['', '## Only a heading', '- a list', '> a quote', '<!-- a comment -->'])
      expect(excerpt(text)).toBe('');
  });
});
