import { describe, expect, it } from 'vitest';
import type { AppContext } from '../src/index.js';
import { renderBrokenLinks } from '../src/index.js';
import { brokenLink, moderation, ctx as readingCtx } from './fixtures.js';

const ctx: AppContext = {
  ...readingCtx,
  account: { displayName: 'Dot', canReview: true },
  csrfToken: 'token-1',
  moderation,
};

describe('the list of broken links', () => {
  it('has the address, the problem, the dates and a link to edit each page', () => {
    const out = renderBrokenLinks(ctx, { links: [brokenLink], hasMore: false });
    const address = 'https://history.example/mill?page=2&amp;x=&quot;1&quot;';
    expect(out).toContain(
      `<a href="${address}" rel="nofollow ugc noopener" class="external-link" target="_blank">`,
    );
    expect(out).toContain('The site says that this page doesn’t exist.');
    expect(out).toContain('Broken since <time datetime="2026-05-20T12:00:00.000Z">May 20, 2026');
    expect(out).toContain('<a href="/edit/elm-park">Edit “Elm &lt;Park&gt;”</a>');
    // The button says which link it is for.
    expect(out).toContain(`This link works<span class="visually-hidden">: ${address}</span>`);
    expect(out).toContain('name="works" value="b1"');
    expect(out).toContain('name="csrf" value="token-1"');
    expect(out).not.toContain('more broken links');
  });

  it('says it if there is no such site', () => {
    const link = { ...brokenLink, problem: 'no-host' as const };
    expect(renderBrokenLinks(ctx, { links: [link], hasMore: false })).toContain(
      'There’s no site with this name anymore.',
    );
  });

  it('shortens a long list of pages, and says that there are more links', () => {
    const show = (pageCount: number) =>
      renderBrokenLinks(ctx, { links: [{ ...brokenLink, pageCount }], hasMore: true });
    expect(show(1)).not.toMatch(/and \d+ more/);
    expect(show(2)).toContain('<li>and 1 more page</li>');
    expect(show(1201)).toContain('<li>and 1,200 more pages</li>');
    expect(show(1)).toContain('There are more broken links.');
  });

  it('shortens a very long address in the name of the button, and only there', () => {
    const address = `https://history.example/${'x'.repeat(500)}`;
    const out = renderBrokenLinks(ctx, { links: [{ ...brokenLink, address }], hasMore: false });
    expect(out).toContain(`href="${address}"`);
    expect(/visually-hidden">: (.*?)<\/span><\/button>/.exec(out)?.[1]).toBe(
      `${address.slice(0, 100)}…`,
    );
  });

  it('says it if nothing is broken', () => {
    expect(renderBrokenLinks(ctx, { links: [], hasMore: false })).toContain(
      'No broken links found.',
    );
  });
});
