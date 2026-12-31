import { describe, expect, it } from 'vitest';
import { MAX_SECTION_LENGTH, pageSections } from '../src/index.js';

describe('pageSections', () => {
  it('has the headings in their order, as plain text', () => {
    expect(
      pageSections(
        [
          '## The *old* mill & `race`',
          'Text',
          '### See [the river](/river)',
          'Setext',
          '---',
          '## <b>Bold</b> &amp; plain',
        ]
          .join('\n\n')
          .replace('Setext\n\n---', 'Setext\n---'),
      ),
    ).toEqual(['The old mill & race', 'See the river', 'Setext', 'Bold & plain']);
  });

  it('names what a wiki link shows', () => {
    const entry = (slug: string) =>
      slug === 'areas/riverside' ? { name: 'Riverside', path: '/areas/riverside' } : undefined;
    expect(pageSections('## In [[areas/riverside]]\n\n## The [[Mill|old mill]]', entry)).toEqual([
      'In Riverside',
      'The old mill',
    ]);
  });

  it('leaves out what is no section of the page, and one that comes twice', () => {
    expect(
      pageSections('## Menu\n\n```\n## Code\n```\n\n> ## Quote\n\n- ## List\n\n##\n\n## Menu'),
    ).toEqual(['Menu']);
    expect(pageSections('')).toEqual([]);
  });

  it('cuts a heading that is too long to keep', () => {
    expect(pageSections(`## ${'x'.repeat(MAX_SECTION_LENGTH + 50)}`)).toEqual([
      'x'.repeat(MAX_SECTION_LENGTH),
    ]);
  });
});
