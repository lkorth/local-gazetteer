import { EMPTY_PAGE_FORM, KINDS_WITH, diffHunks, diffLines } from '@local-gazetteer/core';
import type { PageFormFields, RevisionSummary } from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import type { AppContext, EditorView, StaleEdit } from '../src/index.js';
import {
  formatDateTime,
  photoInText,
  renderDevMailbox,
  renderDiff,
  renderEditor,
  renderHistory,
  renderMessage,
  renderNotFound,
  renderReviewQueue,
  renderRevision,
  renderSignIn,
  renderSignInSent,
  renderVerify,
} from '../src/index.js';
import { ctx as readingCtx, photo } from './fixtures.js';

const signedOut: AppContext = { ...readingCtx, account: null, csrfToken: null };
const ctx: AppContext = {
  ...readingCtx,
  assets: { ...readingCtx.assets, editorScript: '/assets/editor-0123abcd.js' },
  account: { displayName: 'Dot <3', canReview: true },
  csrfToken: 'tok"en',
};
const siteWithoutLicense = { ...readingCtx.config.site, contentLicense: undefined };
const noLicense: AppContext = {
  ...ctx,
  config: { ...ctx.config, site: siteWithoutLicense },
};

const editor: EditorView = {
  slug: 'luckys-diner',
  pagePath: '/luckys-diner',
  currentTitle: "Lucky's Diner",
  vocabulary: readingCtx.vocabulary,
  fields: {
    ...EMPTY_PAGE_FORM,
    title: "Lucky's <Diner>",
    type: 'place',
    placeType: 'restaurant',
    otherPlaceTypes: [],
    eventCategories: [],
    area: 'old-town',
    body: '</textarea><script>alert(1)</script>',
  },
  baseRevisionId: 'rev-1',
  editSummary: '',
  errors: [],
};

const revision: RevisionSummary = {
  id: 'rev-2',
  slug: 'luckys-diner',
  parentRevisionId: 'rev-1',
  authorId: 'u1',
  authorName: 'Sam',
  summary: 'Fixed <hours>',
  status: 'published',
  createdAt: '2026-03-16T01:00:00.000Z',
  publishedAt: '2026-03-16T01:00:00.000Z',
};

const NO_PHOTOS = { main: undefined, inText: '' };
const hunks = diffHunks(diffLines('a\nold\n\nc\n', 'a\nnew\n\nc\n'));

describe('app layout', () => {
  it('asks search engines to skip the page, loads the editor script and shows the account', () => {
    const out = renderMessage(ctx, { title: 'Hi', path: '/login', paragraphs: ['One.'] });
    expect(out).not.toContain('data-clear-draft');
    expect(
      renderMessage(ctx, { title: 'Hi', path: '/edit/x', paragraphs: [], clearDraft: 'x"y' }),
    ).toContain('<div data-clear-draft="x&quot;y" hidden></div>');
    expect(out).toContain('<meta name="robots" content="noindex">\n<link rel="canonical"');
    expect(out).toContain(
      '<script type="module" src="/assets/reader-0123abcd.js"></script>\n<script type="module" src="/assets/editor-0123abcd.js"></script>\n</head>',
    );
    expect(out).toContain('<body class="app">');
  });

  it('loads no script without a build', () => {
    const noBuild = { ...signedOut, assets: { stylesheets: signedOut.assets.stylesheets } };
    expect(renderMessage(noBuild, { title: 'Hi', path: '/x', paragraphs: [] })).not.toContain(
      '<script',
    );
  });

  it('has the same header signed in or out, so the page does not jump', () => {
    const header = (out: string) => out.slice(out.indexOf('<header'), out.indexOf('</header>'));
    const a = renderMessage(ctx, { title: 'Hi', path: '/edit/x', paragraphs: [] });
    const b = renderMessage(signedOut, { title: 'Hi', path: '/edit/x', paragraphs: [] });
    expect(header(a)).toBe(header(b));
    expect(header(a)).toContain('<a href="/account">Account</a>');
    expect(header(a)).not.toContain('Dot');
    // The editor is below the path that adds a page, and it is no part of that.
    expect(a.slice(a.indexOf('<footer'))).not.toContain('aria-current');
    expect(renderMessage(ctx, { title: 'Hi', path: '/account', paragraphs: [] })).toContain(
      '<a href="/account" aria-current="page">Account</a>',
    );
  });
});

describe('renderEditor', () => {
  it('escapes every field, including a body that tries to close the text area', () => {
    const out = renderEditor(ctx, editor);
    expect(out).toContain('value="Lucky&#39;s &lt;Diner&gt;"');
    expect(out).toContain('>\n&lt;/textarea&gt;&lt;script&gt;alert(1)&lt;/script&gt;</textarea>');
    expect(out).toContain('name="csrf" value="tok&quot;en"');
    expect(out).not.toContain('<script>alert');
  });

  it('names the script of the visual editor if the site has one', () => {
    expect(renderEditor(ctx, editor)).not.toContain('data-visual');
    const assets = { ...ctx.assets, visualScript: '/assets/visual-0123abcd.js' };
    const out = renderEditor({ ...ctx, assets }, editor);
    expect(out).toContain(' data-visual="/assets/visual-0123abcd.js"');
    // The editor script loads it, unless someone chose Markdown.
    expect(out).not.toContain('src="/assets/visual');
  });

  it('offers the place types under their groups', () => {
    const out = renderEditor(ctx, editor);
    expect(out).toContain(
      '<optgroup label="Food and drink"><option value="restaurant" selected>Restaurant</option></optgroup>',
    );
    expect(out.indexOf('label="Food and drink"')).toBeLessThan(
      out.indexOf('label="Parks and outdoors"'),
    );
  });

  it('keeps a place type that the vocabulary does not hold, so a save never drops it', () => {
    const out = renderEditor(ctx, {
      ...editor,
      fields: { ...editor.fields, placeType: 'retired-type' },
    });
    expect(out).toContain(
      '<option value="retired-type" selected>retired-type (not in use)</option>',
    );
    expect(renderEditor(ctx, editor)).not.toContain('(not in use)');
  });

  it('keeps a place type whose group is missing, and ignores a blank value', () => {
    const orphan = { ...readingCtx.vocabulary, groups: readingCtx.vocabulary.groups.slice(1) };
    const out = renderEditor(ctx, { ...editor, vocabulary: orphan });
    expect(out).toContain('<option value="restaurant" selected>restaurant (not in use)</option>');
    const blank = renderEditor(ctx, { ...editor, fields: { ...editor.fields, placeType: '  ' } });
    expect(blank).not.toContain('(not in use)');
  });

  it('has a menu for each other place type, even for more than a page can have', () => {
    const out = renderEditor(ctx, editor);
    expect(out.match(/name="other_place_type_\d"/g)).toHaveLength(3);
    const many = renderEditor(ctx, {
      ...editor,
      fields: { ...editor.fields, otherPlaceTypes: ['park', 'gone', '', 'restaurant'] },
    });
    expect(many.match(/name="other_place_type_\d"/g)).toHaveLength(4);
    const menu = many.slice(many.indexOf('name="other_place_type_1"'));
    expect(menu).toContain('<option value="park" selected>');
    expect(menu).toContain('<option value="gone" selected>gone (not in use)</option>');
  });

  it('has a menu for each event category, and none on a site without them', () => {
    const fields = { ...editor.fields, eventCategories: ['meeting', 'gone', ''] };
    const out = renderEditor(ctx, { ...editor, fields });
    expect(out.match(/name="event_category_\d"/g)).toHaveLength(3);
    const menu = out.slice(out.indexOf('name="event_category_1"'));
    expect(menu).toContain('<option value="meeting" selected>Public meeting</option>');
    expect(menu).toContain('<option value="gone" selected>gone (not in use)</option>');
    const vocabulary = { ...editor.vocabulary, eventCategories: [] };
    expect(renderEditor(ctx, { ...editor, vocabulary })).not.toContain('event_category_1');
    // What the page names stays in the form.
    expect(renderEditor(ctx, { ...editor, vocabulary, fields })).toContain('event_category_1');
  });

  it('has no tags field for the description page of a tag', () => {
    const out = renderEditor(ctx, { ...editor, slug: 'tags/dogs', entryName: 'dogs' });
    expect(out).not.toContain('name="tags"');
    expect(out).toContain('Only a moderator can change it.');
    expect(
      renderEditor(ctx, { ...editor, slug: 'areas/old-town', entryName: 'Old Town' }),
    ).toContain('name="tags"');
  });

  it('says what readers see of tags that are not approved as they are', () => {
    const vocabulary = {
      ...editor.vocabulary,
      retired: [{ kind: 'tag' as const, slug: 'hounds', name: 'hounds', replacement: 'dogs' }],
      unapprovedTags: [{ slug: 'spam', name: 'spam', status: 'rejected' as const }],
    };
    const render = (tags: string) =>
      renderEditor(ctx, { ...editor, vocabulary, fields: { ...editor.fields, tags } });
    const out = render('Breakfast, hounds spam new-one');
    expect(out).toContain('<code>hounds</code> shows as “dogs”.');
    expect(out).toContain('<code>spam</code> isn’t in use on this site');
    expect(out).toContain('<code>new-one</code> is new.');
    expect(render('breakfast')).not.toContain('tag-notes');
    // The form already says that this is not a tag.
    expect(render('bad_tag!')).not.toContain('tag-notes');
  });

  it('selects the current values', () => {
    const out = renderEditor(ctx, editor);
    expect(out).toContain('<option value="place" selected>Place</option>');
    expect(out).toContain('<option value="restaurant" selected>Restaurant</option>');
    expect(out).toContain('<option value="old-town" selected>Old Town</option>');
    expect(out).not.toContain('<option value="area"');
  });

  it('links to the writing guide above the text, in a new tab, only when configured', () => {
    expect(renderEditor(ctx, editor)).not.toContain('How to write');
    const site = { ...ctx.config.site, writingGuide: { slug: 'house-rules', label: 'Rules <3' } };
    const guided = { ...ctx, config: { ...ctx.config, site } };
    for (const currentTitle of [editor.currentTitle, null])
      expect(renderEditor(guided, { ...editor, currentTitle })).toContain(
        '<a href="/house-rules" target="_blank">Rules &lt;3 (opens in a new tab)</a></p>\n<div class="field">\n<label for="f-body">',
      );
  });

  it('shows the content license before publishing, in a new tab, so the text stays', () => {
    expect(renderEditor(ctx, editor)).toMatch(
      /release your text under <a [^>]*rel="license noopener"[^>]*target="_blank"[^>]*>CC BY-SA 4\.0<span/,
    );
    expect(renderEditor(noLicense, editor)).not.toContain('rel="license');
  });

  it('leaves out the area menu when the site has no areas', () => {
    const vocabulary = { ...editor.vocabulary, areas: [] };
    const fields = { ...editor.fields, area: '' };
    const out = renderEditor(ctx, { ...editor, vocabulary, fields });
    expect(out).not.toContain('name="area"');
    expect(out).not.toContain('href="/areas"');
  });

  it('keeps an area that is no longer in use, so saving does not clear it', () => {
    const vocabulary = { ...editor.vocabulary, areas: [] };
    expect(renderEditor(ctx, { ...editor, vocabulary })).toContain(
      '<option value="old-town" selected>old-town (not in use)</option>',
    );
  });

  it('asks for the text first, but on a new page for the title first', () => {
    const textFirst = (out: string) => out.indexOf('id="f-body"') < out.indexOf('id="f-title"');
    expect(textFirst(renderEditor(ctx, editor))).toBe(true);
    expect(textFirst(renderEditor(ctx, { ...editor, currentTitle: null }))).toBe(false);
  });

  it('starts a new page with the place type and a link home for cancel', () => {
    const out = renderEditor(ctx, {
      ...editor,
      currentTitle: null,
      baseRevisionId: null,
      fields: EMPTY_PAGE_FORM,
    });
    // The title is empty, for example after a failed save.
    expect(out).toContain('<h1>Create a page</h1>');
    expect(out).toContain('<title>Create a page · ');
    const named = renderEditor(ctx, { ...editor, currentTitle: null });
    expect(named).toContain('<h1>Create “Lucky&#39;s &lt;Diner&gt;”</h1>');
    expect(out).toContain('<option value="place" selected>Place</option>');
    expect(out).toContain('data-base="new" data-waiting="">');
    expect(renderEditor(ctx, { ...editor, unsaved: true })).toContain(
      'data-base="rev-1" data-waiting="" data-unsaved>',
    );
    expect(out).toContain('<a href="/">Cancel</a>');
    expect(out).not.toContain('View the page');
  });

  it('names the kinds of page that a field is for, as the validation has them', () => {
    const out = renderEditor(ctx, editor);
    const kinds = Object.fromEntries(
      [...out.matchAll(/ data-kinds="([^"]*)">\n<label for="([^"]*)"/g)].map(([, k, id]) => [
        id,
        k,
      ]),
    );
    expect(kinds).toEqual({
      'f-place-type': 'place',
      'f-other-place-type-1': 'place',
      'f-event-category-1': 'event event-series',
      'f-address-street': 'place',
      'f-address-locality': 'place',
      'f-address-postal-code': 'place',
    });
  });

  it('says what a stored page loses as another kind, and only if it has something to lose', () => {
    const stored = { ...EMPTY_PAGE_FORM, type: 'place', placeType: 'park' };
    const note = (extra: Partial<EditorView>) =>
      / id="f-type-note-\d" data-kinds="([^"]*)">([^<]*)</.exec(
        renderEditor(ctx, { ...editor, ...extra }),
      );
    const [, kinds, text] = note({ stored }) ?? [];
    expect(kinds).toBe('event event-series history person-or-group project topic guide');
    expect(text).toContain('removes them: Place type. The history');
    expect(renderEditor(ctx, { ...editor, stored })).toContain(
      'name="type" aria-describedby="f-type-note-1"',
    );
    const event = { ...EMPTY_PAGE_FORM, type: 'event', eventCategories: ['festival'] };
    expect(note({ stored: event })?.[1]).toBe('place history person-or-group project topic guide');
    expect(note({ stored: event })?.[2]).toContain('“Event” and “Event series” pages have');
    // A place and an event series share the mark, so a change between them keeps it.
    for (const [type, words] of [
      ['place', 'This place has closed or is gone'],
      ['event-series', 'This event no longer takes place'],
    ] as const) {
      const former = note({ stored: { ...EMPTY_PAGE_FORM, type, former: 'true' } });
      expect(former?.[1]).toBe('event history person-or-group project topic guide');
      expect(former?.[2]).toContain(`“Place” and “Event series” pages have`);
      expect(former?.[2]).toContain(`removes them: “${words}”. The`);
    }
    expect(note({ stored: { ...EMPTY_PAGE_FORM, type: 'topic' } })).toBeNull();
    expect(note({ stored, entryName: 'Park' })).toBeNull();
    // A new page, or a stored page that nobody could read. The values of the form do not count.
    expect(note({ fields: { ...EMPTY_PAGE_FORM, ...stored } })).toBeNull();
  });

  it('names every field that only some kinds of page have in that note', () => {
    const filled: Record<keyof typeof KINDS_WITH, [Partial<PageFormFields>, string]> = {
      place_type: [{ placeType: 'park' }, 'Place type'],
      other_place_types: [{ otherPlaceTypes: ['park'] }, 'Also listed as'],
      former: [{ former: 'true' }, '“This place has closed or is gone”'],
      address: [
        { addressStreet: '1 Hill Street', addressLocality: 'Otherville', addressPostalCode: '1' },
        'Street address, Locality, Postal code',
      ],
      event_categories: [{ eventCategories: ['festival'] }, 'Event categories'],
    };
    expect(Object.keys(filled)).toEqual(Object.keys(KINDS_WITH));
    for (const [key, [values, names]] of Object.entries(filled)) {
      const stored = { ...EMPTY_PAGE_FORM, ...values };
      expect(renderEditor(ctx, { ...editor, stored }), key).toContain(
        `removes them: ${names}. The`,
      );
    }
  });

  it('has a checkbox for what belongs to the past, which keeps its state, but not on a description page', () => {
    const box = (extra: Partial<EditorView> = {}) =>
      /<div class="field" data-kinds="place event-series">\n<label class="check">(<input [^>]*id="f-former"[^>]*>) (.*)<\/label>/.exec(
        renderEditor(ctx, { ...editor, ...extra }),
      );
    // The stylesheet shows the words of the chosen kind. Without :has(), all of them show.
    expect(box()?.[2]).toBe(
      '<span><span data-kinds="place">This place has closed or is gone</span><span class="kind-hint"> / </span><span data-kinds="event-series">This event no longer takes place</span></span>',
    );
    expect(box()?.[1]).toContain('type="checkbox" id="f-former" name="former" value="true" aria-');
    expect(box({ fields: { ...editor.fields, former: 'true' } })?.[1]).toContain(' checked');
    const problem = box({ errors: ['former is only allowed on place and event-series pages'] });
    expect(problem?.[1]).toContain('aria-invalid="true"');
    expect(
      renderEditor(ctx, { ...editor, slug: 'areas/old-town', entryName: 'Old Town' }),
    ).not.toContain('name="former"');
  });

  it('locks the title and type of a description page', () => {
    const out = renderEditor(ctx, { ...editor, slug: 'areas/old-town', entryName: 'Old Town' });
    expect(out).toContain('name="title" readonly value="Old Town"');
    expect(out).toContain('This page describes Old Town, so its title is that name.');
    expect(out).toContain('<option value="description" selected>Description</option>');
    expect(out).not.toContain('name="place_type"');
    expect(out).not.toContain('name="area"');
    expect(out).toContain('action="/edit/areas/old-town"');
  });

  it('has the fields of an address, without autofill, but not on a description page', () => {
    const fields = { ...editor.fields, addressStreet: '112 "Hill" Street' };
    const config = {
      ...ctx.config,
      address: { region: 'XX', postalCode: '00000' },
      labels: { ...ctx.config.labels, addressLocality: 'Village', postalCode: 'ZIP code' },
    };
    const out = renderEditor({ ...ctx, config }, { ...editor, fields });
    expect(out).toMatch(/name="address_street" autocomplete="off"[^>]*value="112 &quot;Hill&quot;/);
    expect(out).toContain('<label for="f-address-locality">Village</label>');
    expect(out).toContain('Only if the address isn’t in Anytown.');
    expect(out).toContain('<label for="f-address-postal-code">ZIP code</label>');
    expect(out).toContain('Only if it isn’t 00000, or if the address isn’t in Anytown.');
    const plain = renderEditor(ctx, editor);
    expect(plain).toContain('<label for="f-address-locality">Locality</label>');
    expect(plain).toContain('<label for="f-address-postal-code">Postal code</label>');
    const described = renderEditor(ctx, { ...editor, slug: 'types/park', entryName: 'Park' });
    expect(described).not.toContain('address_street');
    expect(described).toContain('name="lat"');
  });

  it('has a map that sets the location, if there are streets to show and a script', () => {
    const map = { ...ctx.config.map, basemap: { file: 'anytown-1.pmtiles' } };
    const config = { ...ctx.config, map };
    const assets = { ...ctx.assets, mapScript: '/assets/map-0123abcd.js' };
    const out = renderEditor({ ...ctx, config, assets }, editor);
    expect(out).toContain('data-map data-picker data-center="-100,40"');
    expect(out).toContain('data-basemap="/map/anytown-1.pmtiles"');
    expect(out).toContain('<script type="module" src="/assets/map-0123abcd.js">');
    for (const without of [
      { ...ctx, config },
      { ...ctx, assets },
    ]) {
      const fallback = renderEditor(without, editor);
      expect(fallback).not.toContain('data-picker');
      expect(fallback).not.toContain('map-0123abcd.js');
      expect(fallback).toContain('name="lat"');
    }
  });

  it('lists one or many problems', () => {
    expect(renderEditor(ctx, { ...editor, errors: ['title is required'] })).toContain(
      'Please fix this problem:',
    );
    expect(renderEditor(ctx, { ...editor, errors: ['a', 'b'] })).toContain(
      'Please fix these problems:',
    );
  });

  it('shows a preview, with the red links when there are any', () => {
    const out = renderEditor(ctx, {
      ...editor,
      preview: {
        html: '<p>Safe <em>body</em></p>',
        hasText: true,
        missingLinks: [
          { slug: 'elm-park' },
          { slug: 'oak', suggestion: { slug: 'oak-hill', title: 'Oak <Hill>' } },
        ],
        linkWarnings: [{ kind: 'no-page', link: '/a/<b>' }],
        missingPhotos: ['/media/<none>'],
      },
    });
    expect(out).toContain('<p>Safe <em>body</em></p>');
    expect(out).toContain('<li><code>elm-park</code></li>');
    expect(out).toContain('<li><code>oak</code> Did you mean “Oak &lt;Hill&gt;”?');
    expect(out).toContain(
      '<li><code>/a/&lt;b&gt;</code>: There’s no page at this web address.</li>',
    );
    expect(out).toContain('<li><code>/media/&lt;none&gt;</code></li>');
    const clean = renderEditor(ctx, {
      ...editor,
      preview: { html: '', hasText: false, missingLinks: [], linkWarnings: [], missingPhotos: [] },
    });
    expect(clean).not.toContain('don’t exist yet');
    expect(clean).not.toContain('no photo to show');
    expect(clean).not.toContain('These links');
  });

  it('suggests the address of a page whose title would name an entry', () => {
    const suggestion = { slug: 'events-2026', title: 'Events/2026' };
    const preview = {
      html: '',
      hasText: true,
      missingLinks: [{ slug: 'events-20266', suggestion }],
      linkWarnings: [],
      missingPhotos: [],
    };
    expect(renderEditor(ctx, { ...editor, preview })).toContain(
      'write <code>[[events-2026]]</code>',
    );
  });

  it('shortens long lists of links in the preview', () => {
    const show = (count: number) => {
      const numbers = Array.from({ length: count }, (_, i) => i);
      const preview = {
        html: '',
        hasText: true,
        missingLinks: numbers.map((i) => ({ slug: `missing-${i}` })),
        linkWarnings: numbers.map((i) => ({ kind: 'own' as const, link: `/admin/${i}` })),
        missingPhotos: [],
      };
      return renderEditor(ctx, { ...editor, preview });
    };
    expect(show(20)).not.toMatch(/<li>and \d+ more/);
    const out = show(32);
    expect(out.match(/<code>missing-/g)).toHaveLength(20);
    expect(out.match(/<code>\/admin\//g)).toHaveLength(20);
    expect(out.match(/<li>and 12 more<\/li>/g)).toHaveLength(2);
  });

  it('shows the summary in the preview only while the text is empty, as the page does', () => {
    const lead = (summary: string, hasText: boolean) =>
      renderEditor(ctx, {
        ...editor,
        fields: { ...editor.fields, summary },
        preview: { html: '', hasText, missingLinks: [], linkWarnings: [], missingPhotos: [] },
      }).match(/<p class="page-summary">.*?<\/p>/s)?.[0];
    expect(lead(' Swings & shade. \r\n', false)).toBe(
      '<p class="page-summary">Swings &amp; shade.</p>',
    );
    expect(lead('Swings & shade.', true)).toBeUndefined();
    expect(lead(' \r\n ', false)).toBeUndefined();
  });

  it('says where the summary shows', () => {
    expect(renderEditor(ctx, editor)).toContain(
      '<p class="hint" id="f-summary-hint">One sentence for lists, search results and the map. The page itself shows it only while it has no text.</p>',
    );
  });

  it('explains a conflict and shows the other edit', () => {
    const out = renderEditor(ctx, { ...editor, conflict: { hunks } });
    expect(out).toContain('Someone else changed this page');
    expect(out).toContain(
      '<li class="diff-removed"><del>old</del></li><li class="diff-added"><ins>new</ins></li>',
    );
  });
});

describe('renderDiff', () => {
  it('says when nothing changed and keeps empty lines visible', () => {
    expect(String(renderDiff([]))).toContain('No changes to the text.');
    expect(String(renderDiff(diffHunks(diffLines('a\n', 'a\n\n'))))).toContain('<ins> </ins>');
    expect(String(renderDiff(diffHunks(diffLines('\nx', 'x'))))).toContain('<del> </del>');
    expect(String(renderDiff(hunks))).toContain('<li class="diff-same"> </li>');
  });
});

describe('sign-in pages', () => {
  it('renders the sign-in form with errors and the typed address', () => {
    const out = renderSignIn(signedOut, { next: '/edit/x', email: 'a"b', errors: ['Bad'] });
    expect(out).toContain('value="a&quot;b"');
    expect(out).toContain('<li id="problem-1">Bad</li>');
    expect(renderSignIn(signedOut, { next: '/' })).not.toContain('notice--error');
  });

  it('explains the link at the email field, which 1Password leaves alone', () => {
    const field = (errors: string[]) =>
      /<input id="f-email"[^>]*>/.exec(renderSignIn(signedOut, { next: '/', errors }))?.[0];
    expect(renderSignIn(signedOut, { next: '/' })).toContain(
      '<p class="hint" id="f-email-hint">We’ll send you a link',
    );
    expect(field([])).toContain('aria-describedby="f-email-hint"');
    expect(field([])).toContain('autocomplete="email" data-1p-ignore');
    expect(field(['Enter a full email address'])).toContain(
      'aria-describedby="f-email-hint problem-1"',
    );
  });

  it('links to the privacy page where someone gives an address or a name, in a new tab', () => {
    const site = { ...ctx.config.site, privacyPage: { slug: 'your-data', label: 'You <3 us' } };
    const withPage = { ...signedOut, config: { ...ctx.config, site } };
    const link =
      '<a class="entry-link" href="/your-data" target="_blank">You &lt;3 us<span class="visually-hidden"> (opens in a new tab)</span></a></p>\n<div class="form-actions">';
    const view = { token: 't', next: '/', email: 'a@b.example' };
    expect(renderSignIn(withPage, { next: '/' })).toContain(link);
    expect(renderVerify(withPage, { ...view, newAccount: true })).toContain(link);
    expect(renderVerify(withPage, { ...view, newAccount: false })).not.toContain(link);
    const main = (out: string) => out.slice(out.indexOf('<main'), out.indexOf('</main>'));
    expect(main(renderSignIn(signedOut, { next: '/' }))).not.toContain('Privacy');
  });

  it('points to the development mailbox only on a development server', () => {
    const view = { email: 'a@b.example', next: '/' };
    expect(renderSignInSent(signedOut, { ...view, devMailbox: true })).toContain(
      '/login/dev-mailbox',
    );
    expect(renderSignInSent(signedOut, { ...view, devMailbox: false })).not.toContain(
      '/login/dev-mailbox',
    );
  });

  it('leads to a new link without losing the way on, and never repeats the address there', () => {
    const view = { email: 'a@b.example', next: '/edit?title="Elm"&x=1', devMailbox: false };
    expect(renderSignInSent(signedOut, view)).toContain(
      '<a href="/login?next=%2Fedit%3Ftitle%3D%22Elm%22%26x%3D1">ask for a new link</a>',
    );
  });

  it('asks a new account for a display name and states the license', () => {
    const out = renderVerify(signedOut, {
      token: 't',
      next: '/',
      email: 'a&b@anytown.example',
      newAccount: true,
      displayName: 'X',
      errors: ['Short'],
    });
    expect(out).toContain('Create your account');
    expect(out).toContain('New account for <strong>a&amp;b@anytown.example</strong>.');
    expect(out).toContain('name="display_name"');
    expect(out).toMatch(/released under <a [^>]*rel="license noopener"[^>]*target="_blank"/);
    expect(
      renderVerify(noLicense, { token: 't', next: '/', email: 'a@b.example', newAccount: true }),
    ).not.toContain('rel="license');
    const existing = renderVerify(signedOut, {
      token: 't',
      next: '/',
      email: 'a@b.example',
      newAccount: false,
    });
    expect(existing).toContain('Signing in as <strong>a@b.example</strong>.');
    expect(existing).not.toContain('display_name');
    expect(existing).toContain('>Sign in</button>');
  });

  it('lists development mail with clickable, escaped links', () => {
    const out = renderDevMailbox(ctx, [
      {
        to: 'a@b.example',
        subject: 'Sign in',
        text: 'Open http://localhost:8787/login/verify?token=x&next=%2F now.\n<b>',
        sentAt: '2026-03-16T01:00:00.000Z',
      },
    ]);
    expect(out).toContain(
      '<a href="http://localhost:8787/login/verify?token=x&amp;next=%2F">http://localhost:8787/<wbr>login/<wbr>verify?token=x&amp;next=%2F</a> now.\n&lt;b&gt;',
    );
    expect(renderDevMailbox(ctx, [])).toContain('No messages yet.');
  });
});

describe('history and revisions', () => {
  it('lists revisions with their status and marks the current one', () => {
    const out = renderHistory(ctx, {
      slug: 'luckys-diner',
      title: "Lucky's Diner",
      pagePath: '/luckys-diner',
      currentRevisionId: 'rev-2',
      revisions: [
        revision,
        { ...revision, id: 'rev-3', status: 'pending', summary: '' },
        { ...revision, id: 'rev-1', status: 'rejected' },
        { ...revision, id: 'rev-0', status: 'published' },
      ],
    });
    expect(out).toContain('<span class="badge">Current</span>');
    expect(out).toContain('<span class="badge">Waiting for review</span>');
    expect(out).toContain('<span class="badge">Rejected</span>');
    expect(out).toContain('<p>Fixed &lt;hours&gt;</p>');
    expect(out).toContain('href="/edit/luckys-diner/revisions/rev-0"');
    expect(
      renderHistory(ctx, {
        slug: 'x',
        title: 'X',
        pagePath: '/x',
        currentRevisionId: null,
        revisions: [],
      }),
    ).toContain('No revisions yet.');
  });

  it('shows a revision with its diff and an optional restore form', () => {
    const view = {
      slug: 'luckys-diner',
      title: "Lucky's Diner",
      pagePath: '/luckys-diner',
      revision,
      hunks,
      photos: NO_PHOTOS,
      isCurrent: false,
      currentRevisionId: 'rev-3',
      canRestore: true,
    };
    const out = renderRevision(ctx, view);
    expect(out).toContain('Changes from the previous version');
    expect(out).toContain('action="/edit/luckys-diner/revisions/rev-2/restore"');
    expect(out).toContain('name="base_revision_id" value="rev-3"');
    const hidden = renderRevision(ctx, { ...view, hunks: null, canRestore: false });
    expect(hidden).toContain('Only reviewers and the author can see its text.');
    expect(hidden).not.toContain('class="diff"');
    const first = renderRevision(ctx, {
      ...view,
      revision: { ...revision, parentRevisionId: null, summary: '', status: 'reverted' },
      isCurrent: true,
      canRestore: false,
    });
    expect(first).toContain('First version');
    expect(first).toContain('Reverted, the current version.');
    expect(first).not.toContain('restore');
  });
});

describe('a hidden version', () => {
  const hidden: RevisionSummary = { ...revision, summary: null, hidden: true };
  const view = {
    slug: 'luckys-diner',
    title: 'Diner',
    pagePath: '/luckys-diner',
    hunks: null,
    photos: null,
    isCurrent: false,
    currentRevisionId: 'rev-3',
    canRestore: false,
  };

  it('keeps its time and its author in the history', () => {
    const out = renderHistory(ctx, { ...view, revisions: [hidden] });
    expect(out).toContain('<span class="badge badge--hidden">Hidden</span>');
    expect(out).toContain('<p>A moderator hid this version.</p>');
    expect(out).toContain(revision.authorName);
  });

  it('says why there are no changes, here and in the version after it', () => {
    expect(renderRevision(ctx, { ...view, revision: hidden })).toContain(
      'A moderator hid this version. Its text and its description can’t be shown.',
    );
    const next = renderRevision(ctx, { ...view, revision, previousIsHidden: true });
    expect(next).toContain('A moderator hid the version before this one');
    expect(next).not.toContain('/admin/versions/');
  });

  it('has a link only for people who may hide versions', () => {
    const link = (hiding: 'hide' | 'see-why' | 'read') =>
      /<a href="\/admin\/versions\/rev-2">([^<]*)</.exec(
        renderRevision(ctx, { ...view, revision, hiding }),
      )?.[1];
    expect([link('hide'), link('see-why'), link('read')]).toEqual([
      'Hide this version',
      'See why this version is hidden',
      'Read this hidden version or show it again',
    ]);
  });
});

describe('the history and the edits of a page that is not published', () => {
  it('do not link to the page', () => {
    const view = { slug: 'mill', title: 'Mill', pagePath: null, currentRevisionId: null };
    const history = renderHistory(ctx, {
      ...view,
      revisions: [{ ...revision, status: 'pending' }],
    });
    expect(history).toContain('<h1>History of “Mill”</h1>');
    expect(history).not.toContain('class="breadcrumb"');
    const edit = {
      ...view,
      revision,
      hunks,
      photos: NO_PHOTOS,
      isCurrent: false,
      canRestore: false,
    };
    const out = renderRevision(ctx, edit);
    expect(out).toContain('<title>Edit to Mill');
    expect(out).toContain(
      '<p class="breadcrumb">Mill <a href="/edit/mill/history">History</a></p>',
    );
    // Without the text of a rejected edit, its title is missing too.
    expect(renderRevision(ctx, { ...edit, hunks: null })).toContain(
      '<p class="breadcrumb"><a href="/edit/mill/history">History</a></p>',
    );
  });
});

describe('the main photo in the editor', () => {
  const found = photoInText(photo, null);
  const path = `/media/${photo.id}`;
  const form = (extra: Partial<EditorView>, mainPhoto = '', pastedMainPhoto = '') =>
    renderEditor(ctx, {
      ...editor,
      ...extra,
      fields: { ...editor.fields, mainPhoto, pastedMainPhoto },
    });
  const chosen = (out: string) =>
    [...out.matchAll(/name="main_photo" value="([^"]*)" checked/g)].map(([, value]) => value);

  it('is a choice between the photos of the text and none', () => {
    const photos = [{ id: photo.id, found }];
    const out = form({ takesPhotos: true, photos });
    expect(chosen(out)).toEqual(['']);
    expect(out).toContain(`name="main_photo" value="${path}"> <picture><source`);
    expect(out).toContain('<span>A &lt;red&gt; brick library</span>');
    expect(chosen(form({ takesPhotos: true, photos }, path))).toEqual([path]);
  });

  it('keeps the choice when nothing is known about the photo, and says no more', () => {
    const out = form({}, path);
    expect(chosen(out)).toEqual([path]);
    expect(out).toContain(`<span>The photo at <code>${path}</code></span>`);
  });

  it('gives back a text that names no photo, with its problem', () => {
    const errors = ['main_photo must be /media/ and the id of a photo'];
    const out = form({ takesPhotos: true, errors }, path, 'the <mill>');
    expect(out).toContain(
      '<a href="#f-main-photo">“Main photo” needs the line or web address of one photo on this site.</a>',
    );
    expect(out).toMatch(/id="f-main-photo"[^>]*aria-invalid="true" value="the &lt;mill&gt;"/);
    // Someone who empties the field is back at the choice.
    expect(chosen(out)).toEqual([path]);
  });

  it('offers no new photo on a site that takes none', () => {
    const photos = [{ id: photo.id, found }];
    expect(form({ takesPhotos: true, photos }, path)).toContain('data-add-main-photo');
    const out = form({ photos }, path);
    expect(out).not.toMatch(/data-add-main-photo|Add a main photo/);
    expect(chosen(out)).toEqual([path]);
    expect(out).toContain('name="main_photo_address"');
  });

  it('offers a removed photo only while it is chosen', () => {
    const photos = [{ id: photo.id, found: { kind: 'removed' as const } }];
    expect(form({ takesPhotos: true, photos })).not.toContain('This photo was removed');
    expect(form({ photos }, path)).toContain('This photo was removed');
  });

  it('is not there on a site without photos', () => {
    expect(form({})).not.toContain('main_photo');
  });

  it('is at the top of the preview', () => {
    const preview = {
      html: '<p>Hi</p>',
      hasText: true,
      missingLinks: [],
      linkWarnings: [],
      missingPhotos: [],
    };
    expect(form({ preview: { ...preview, mainPhoto: found } })).toMatch(
      /<figure class="main-photo">.*<\/figure>\s*<div class="page-body">/s,
    );
  });
});

describe('renderReviewQueue', () => {
  it('lists edits with approve and reject, and only reject for a stale edit', () => {
    const out = renderReviewQueue(
      ctx,
      [
        {
          revision,
          title: "Lucky's Diner",
          pagePath: '/luckys-diner',
          hunks,
          photos: NO_PHOTOS,
          needsApproval: false,
          stale: null,
        },
        {
          revision: { ...revision, id: 'rev-9', parentRevisionId: null, summary: '' },
          title: 'New Place',
          pagePath: '/new-place',
          hunks,
          photos: NO_PHOTOS,
          needsApproval: false,
          stale: { kind: 'unknown' },
        },
      ],
      [],
    );
    expect(out).toContain('action="/admin/review/rev-2"');
    expect(out.match(/value="approve"/g)).toHaveLength(1);
    expect(out.match(/value="reject"/g)).toHaveLength(2);
    expect(out).toContain(', a new page');
    expect(out).toContain('can’t approve it as it is');
    expect(renderReviewQueue(ctx, [], [])).toContain('Nothing is waiting for review.');
  });
});

describe('an edit whose page changed after it was sent', () => {
  const item = { revision, title: 'X', pagePath: '/x', hunks, photos: NO_PHOTOS };
  const queue = (stale: StaleEdit, isOwn = false) =>
    renderReviewQueue(ctx, [{ ...item, needsApproval: false, stale, isOwn }], []);

  it('can be approved if it fits, and the form says what the reviewer saw', () => {
    const out = queue({ kind: 'ready', currentRevisionId: 'rev-7', hash: 'abc' });
    expect(out).toContain('The page changed after Sam sent this edit. The comparison above');
    expect(out).toContain('<input type="hidden" name="current_revision_id" value="rev-7">');
    expect(out).toContain('<input type="hidden" name="result_hash" value="abc">');
    expect(out).toContain('value="approve"');
  });

  it.each<[StaleEdit, string]>([
    [{ kind: 'overlap' }, 'Someone changed the same part of the page after Sam sent this edit'],
    [{ kind: 'contained' }, 'The page already has everything that this edit changes'],
    [
      { kind: 'invalid', errors: ['a page can have at most 30 tags'] },
      'both changes don’t work together, so you can’t approve it as it is: ',
    ],
    [{ kind: 'unknown' }, 'The page changed after this edit was made'],
  ])('can only be rejected otherwise (%#)', (stale, words) => {
    const out = queue(stale);
    expect(out).toContain(words);
    expect(out).not.toContain('value="approve"');
    expect(out).not.toContain('result_hash');
    expect(out).toContain('value="reject"');
  });

  it('leads its own author to the editor', () => {
    const link = '<a href="/edit/luckys-diner">Open your edit in the editor</a>';
    expect(queue({ kind: 'overlap' }, true)).toContain(link);
    expect(queue({ kind: 'overlap' }, true)).toContain('after you sent this edit');
    expect(queue({ kind: 'overlap' })).not.toContain(link);
    expect(queue({ kind: 'overlap' })).toContain('When Sam opens the editor of this page');
  });

  it('is tied to the version that went live, and has words of its own', () => {
    const result = { ...revision, combines: 'rev-9' };
    const sent = { ...revision, id: 'rev-9', status: 'pending', replaced: true } as const;
    const view = {
      slug: 'luckys-diner',
      title: 'Diner',
      pagePath: '/luckys-diner',
      currentRevisionId: 'rev-2',
    };
    const history = (...revisions: RevisionSummary[]) => renderHistory(ctx, { ...view, revisions });
    const out = history(result, { ...sent, combinedAs: 'rev-2' });
    expect(out).toContain(
      '<a href="/edit/luckys-diner/revisions/rev-9">See the edit as it was sent</a>',
    );
    expect(out).toContain(
      '<a href="/edit/luckys-diner/revisions/rev-2">See the version that went live</a>',
    );
    expect(out).toContain('<span class="badge">Approved with newer changes</span>');
    expect(history({ ...result, hidden: true })).not.toContain('See the edit as it was sent');
  });
});

describe('a protected page', () => {
  it('says in the queue why its edits wait', () => {
    const queue = (needsApproval: boolean) =>
      renderReviewQueue(
        ctx,
        [
          {
            revision,
            title: 'X',
            pagePath: '/x',
            hunks,
            photos: NO_PHOTOS,
            needsApproval,
            stale: null,
          },
        ],
        [],
      );
    expect(queue(true)).toContain('This page is protected, so only a moderator or an admin');
    expect(queue(false)).not.toContain('is protected');
  });

  it('says in the editor that the change will wait, before the form', () => {
    const out = renderEditor(ctx, { ...editor, needsModerator: true });
    const [before = ''] = out.split('<form class="editor"');
    expect(before).toContain('Every change to this page needs approval.');
    expect(renderEditor(ctx, editor)).not.toContain('needs approval');
  });

  it('shows its state and the link to the form in the history, only to a moderator', () => {
    const history = (protection?: { needsApproval: boolean }) =>
      renderHistory(ctx, {
        slug: 'areas/old-town',
        title: 'Old Town',
        pagePath: '/neighborhoods/old-town',
        currentRevisionId: null,
        revisions: [revision],
        ...(protection ? { protection } : {}),
      });
    const link = '<a href="/admin/protected/areas/old-town">Protection</a>';
    expect(history()).not.toMatch(/admin\/protected|is protected/);
    expect(history({ needsApproval: false })).toContain(link);
    expect(history({ needsApproval: false })).not.toContain('is protected');
    expect(history({ needsApproval: true })).toContain(link);
    expect(history({ needsApproval: true })).toContain('This page is protected.');
  });
});

describe('renderNotFound', () => {
  it('offers to create a page that could live at the path', () => {
    expect(renderNotFound(readingCtx, '/elm-park', 'elm-park')).toContain(
      '<a class="button" href="/edit?title=elm%20park">Create this page</a>',
    );
    expect(renderNotFound(readingCtx, '/a/b')).not.toContain('Create this page');
  });
});

describe('the times that the reader script makes relative', () => {
  it('are marked in the history and in the review queue', () => {
    const marked = /<time datetime="[^"]+" data-relative>[A-Z][a-z]+ \d+, \d{4}, [^<]+<\/time>/g;
    const history = { slug: 'x', title: 'X', pagePath: '/x', currentRevisionId: null };
    expect(renderHistory(ctx, { ...history, revisions: [revision] }).match(marked)).toHaveLength(1);
    const item = {
      revision,
      title: 'X',
      pagePath: '/x',
      hunks: [],
      photos: NO_PHOTOS,
      needsApproval: false,
      stale: null,
    };
    expect(renderReviewQueue(ctx, [item], []).match(marked)).toHaveLength(1);
  });
});

describe('formatDateTime', () => {
  it('formats in the locality’s time zone', () => {
    expect(formatDateTime('2026-03-16T01:00:00.000Z', readingCtx.config)).toBe(
      'Mar 15, 2026, 8:00 PM',
    );
  });
});
