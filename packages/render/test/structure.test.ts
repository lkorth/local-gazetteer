import type { AccountDetails, EntryData, Vocabulary } from '@local-gazetteer/core';
import {
  EMPTY_ENTRY_FORM,
  EMPTY_PAGE_FORM,
  checkAccountEdit,
  checkDisplayName,
  diffHunks,
  diffLines,
  entryFromForm,
  findEntry,
  formFromEntry,
  renderMarkdown,
  retireProblems,
  routesFor,
  sourceFromForm,
  withRetired,
} from '@local-gazetteer/core';
import { testConfig, testVocabulary } from '@local-gazetteer/core/testing';
import { describe, expect, it } from 'vitest';
import type { AccountAdminView, AppContext, EditorView, EntryView } from '../src/index.js';
import * as render from '../src/index.js';
import { ctx, diner, oldTown, recent, summaries } from './fixtures.js';

// The structure that a screen reader depends on, for every page that the engine renders. The
// end-to-end tests check the pages of Anytown, which do not have every state.

const app: AppContext = {
  ...ctx,
  account: { displayName: 'Dot', canReview: true },
  csrfToken: 'token-1',
};
const { html: bodyHtml } = renderMarkdown(
  '# A main heading\n\n## Below it\n\nText.[^1]\n\n[^1]: A note.',
  { siteOrigin: testConfig.site.origin },
);
const page = {
  page: { ...diner, address: { street: '1 Hill Street' } },
  bodyHtml,
  backlinks: [{ slug: 'elm-park', title: 'Elm Park' }],
};
const described = { page: oldTown, bodyHtml, backlinks: [] };
const hunks = diffHunks(diffLines('a\nold\n', 'a\nnew\n'));
const { areas, groups, placeTypes, eventCategories, tags } = testVocabulary;
const undecided: Vocabulary = {
  ...testVocabulary,
  unapprovedTags: [
    { slug: 'cats', name: 'cats', status: 'proposed' },
    { slug: 'spam', name: 'spam', status: 'rejected' },
  ],
};
const entry = (slug: string) => (findEntry(testVocabulary, slug) as { entry: EntryData }).entry;
const retired = withRetired(testVocabulary, entry('areas/old-town'), 'riverside');

const fields = { ...EMPTY_PAGE_FORM, title: "Lucky's Diner", type: 'place' };
const editor: EditorView = {
  slug: 'luckys-diner',
  pagePath: '/luckys-diner',
  currentTitle: "Lucky's Diner",
  vocabulary: testVocabulary,
  fields,
  baseRevisionId: 'rev-1',
  editSummary: '',
  errors: [],
};
const revision = {
  id: 'rev-2',
  slug: 'luckys-diner',
  parentRevisionId: 'rev-1',
  authorId: 'u1',
  authorName: 'Sam',
  summary: 'Fixed the hours',
  status: 'published',
  createdAt: '2026-03-16T01:00:00.000Z',
  publishedAt: '2026-03-16T01:00:00.000Z',
} as const;
const reviewed = { revision, title: 'Diner', pagePath: '/luckys-diner', hunks };

const entryPage = (slug: string, vocabulary: Vocabulary, extra: Partial<EntryView> = {}) => {
  const found = findEntry(vocabulary, slug)!;
  return render.renderEntry(app, {
    kind: found.entry.kind,
    ...found,
    version: 'v1',
    form: formFromEntry(found.entry),
    vocabulary,
    uses: 2,
    errors: [],
    ...extra,
  });
};
const newEntry = (extra: Partial<EntryView>) =>
  render.renderEntry(app, {
    kind: 'place-type',
    entry: null,
    version: '',
    form: EMPTY_ENTRY_FORM,
    vocabulary: testVocabulary,
    uses: 0,
    errors: [],
    ...extra,
  });

const sam: AccountDetails = {
  id: 'u-sam',
  displayName: 'Sam',
  trustLevel: 'trusted',
  status: 'active',
  createdAt: '2026-03-16T01:00:00.000Z',
  publishedEdits: 1,
  email: 'sam@anytown.example',
  version: 1,
  onlyAdmin: false,
};
const change = {
  actorId: 'u-dot',
  actorName: 'Dot',
  accountId: 'u-sam',
  accountName: 'Sam',
  at: '2026-03-16T01:00:00.000Z',
  previousLevel: 'new',
  reason: 'Helps a lot',
} as const;
const changes: AccountAdminView['changes'] = [
  { ...change, edit: { trustLevel: 'trusted' } },
  { ...change, edit: { status: 'suspended' } },
  { ...change, edit: null },
];
const account = (extra: Partial<AccountAdminView> = {}) =>
  render.renderAccountAdmin(app, {
    account: sam,
    changes,
    hasOlderChanges: true,
    isSelf: false,
    ...extra,
  });
const accounts = { staff: [sam], others: [sam], changes, hasOlderChanges: true };

/** As the server says them. Its tests check that they are tied to their fields. */
const NO_EMAIL = 'Enter a whole email address, such as name@example.com';
const NO_CHOICE = 'choose a replacement, or choose that there is none';

/** Every page. The name starts with the template, so that the first test can find a missing one. */
const PAGES: Record<string, string> = {
  renderHome: render.renderHome(ctx, { recent, pages: summaries }),
  'renderHome, empty': render.renderHome(ctx, { recent: [], pages: [] }),
  renderPage: render.renderPage(ctx, page),
  renderRecent: render.renderRecent(ctx, recent),
  renderOffline: render.renderOffline(ctx),
  renderAreaIndex: render.renderAreaIndex(ctx, summaries),
  renderArea: render.renderArea(ctx, { area: areas[0]!, pages: summaries, page: described }),
  'renderArea, empty': render.renderArea(ctx, { area: areas[0]!, pages: [] }),
  renderPlaceTypeIndex: render.renderPlaceTypeIndex(ctx, summaries),
  renderGroup: render.renderGroup(ctx, { group: groups[0]!, pages: summaries, page: described }),
  renderPlaceType: render.renderPlaceType(ctx, { placeType: placeTypes[0]!, pages: summaries }),
  renderEventCategory: render.renderEventCategory(ctx, {
    category: eventCategories[0]!,
    pages: summaries,
    page: described,
  }),
  renderEventCategoryIndex: render.renderEventCategoryIndex(ctx, summaries),
  renderTag: render.renderTag(ctx, { tag: tags[0]!, pages: summaries, page: described }),
  renderTagIndex: render.renderTagIndex(ctx, summaries),
  renderNotFound: render.renderNotFound(ctx, '/elm', 'elm'),
  renderEmptyListing: render.renderEmptyListing(ctx, '/types/zoo', {
    name: 'Zoo',
    storageSlug: 'types/zoo',
  }),
  renderSearch: render.renderSearch(ctx, {
    query: 'pancakes',
    filter: {},
    results: summaries.map((found) => ({ page: found, snippet: '' })),
    more: true,
    vocabulary: testVocabulary,
  }),
  renderMessage: render.renderMessage(app, { title: 'Sorry', path: '/x', paragraphs: ['No.'] }),
  renderSignIn: render.renderSignIn(app, { next: '/', errors: [NO_EMAIL] }),
  renderSignInSent: render.renderSignInSent(app, { email: 'a@anytown.example', devMailbox: true }),
  renderVerify: render.renderVerify(app, {
    token: 't',
    next: '/',
    email: 'a@anytown.example',
    newAccount: true,
    errors: checkDisplayName(''),
  }),
  renderAccount: render.renderAccount(app, {
    displayName: 'Dot',
    pendingReviews: 2,
    proposedTags: 1,
    managesVocabulary: true,
    managesAccounts: true,
  }),
  renderDevMailbox: render.renderDevMailbox(app, []),
  renderEditor: render.renderEditor(app, editor),
  'renderEditor, a new page': render.renderEditor(app, { ...editor, currentTitle: null }),
  'renderEditor, a description': render.renderEditor(app, {
    ...editor,
    slug: 'areas/old-town',
    entryName: 'Old Town',
  }),
  'renderEditor, a conflict and a preview': render.renderEditor(app, {
    ...editor,
    errors: ['title is required', 'tags must be a list of lowercase slugs'],
    conflict: { hunks },
    preview: { html: bodyHtml, missingLinks: ['elm'] },
  }),
  renderHistory: render.renderHistory(app, {
    slug: 'luckys-diner',
    title: 'Diner',
    pagePath: '/luckys-diner',
    currentRevisionId: 'rev-2',
    revisions: [revision],
  }),
  renderRevision: render.renderRevision(app, {
    ...reviewed,
    slug: 'luckys-diner',
    isCurrent: false,
    currentRevisionId: 'rev-3',
    canRestore: true,
  }),
  renderReviewQueue: render.renderReviewQueue(app, [
    { ...reviewed, stale: false },
    { ...reviewed, stale: true },
  ]),
  renderVocabulary: render.renderVocabulary(app, {
    vocabulary: retired,
    uses: new Map(),
    waiting: 2,
  }),
  renderTags: render.renderTags(app, {
    vocabulary: undecided,
    uses: new Map(),
    waiting: 0,
    examples: new Map([['tags/cats', [{ slug: 'elm-park', title: 'Elm Park' }]]]),
    errors: ['cats: already in use'],
  }),
  'renderEntry, new': newEntry({ errors: ['the name is required', 'choose a group'] }),
  'renderEntry, a place type': entryPage('types/park', testVocabulary, {
    retireErrors: [NO_CHOICE],
  }),
  'renderEntry, retired': entryPage('areas/old-town', retired),
  'renderEntry, a tag to decide': entryPage('tags/cats', undecided),
  renderDefaults: render.renderDefaults(app, {
    vocabulary: testVocabulary,
    chosen: new Set(),
    errors: ['choose at least one entry'],
  }),
  renderAccounts: render.renderAccounts(app, { ...accounts, page: 1, hasNext: true }),
  'renderAccounts, page 2': render.renderAccounts(app, { ...accounts, page: 2, hasNext: false }),
  renderAccountSearch: render.renderAccountSearch(app, {
    query: 'sam',
    found: [sam],
    hasMore: true,
  }),
  'renderAccountSearch, empty': render.renderAccountSearch(app, {
    query: 'sam',
    found: [],
    hasMore: false,
  }),
  renderAccountAdmin: account({ isSelf: true }),
  'renderAccountAdmin, suspended': account({ account: { ...sam, status: 'suspended' } }),
  'renderAccountAdmin, a problem': account({
    sent: { input: { trustLevel: '' }, reason: '', version: '1', errors: ['choose a role'] },
  }),
  renderUnsavedAccountForm: render.renderUnsavedAccountForm(app, {
    id: 'u-sam',
    input: { trustLevel: 'admin' },
    reason: 'Helps a lot',
    version: '1',
    errors: ['you are signed out'],
  }),
};

interface Tag {
  name: string;
  attributes: Record<string, string>;
}

/** The opening tags of a page. Text cannot look like one, because the templates escape it. */
function tagsIn(html: string): Tag[] {
  return [...html.matchAll(/<([a-z][a-z0-9]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*>/g)].map(
    ([, name = '', rest = '']) => ({
      name,
      attributes: Object.fromEntries(
        [...rest.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, key = '', value = '']) => [
          key,
          value,
        ]),
      ),
    }),
  );
}

describe('the structure of pages', () => {
  it('is checked for every template', () => {
    const covered = Object.keys(PAGES).map((name) => name.split(',')[0]);
    // Parts of a page, and a file that is no page.
    const parts = ['renderLayout', 'renderDiff', 'renderMapPlaces'];
    const templates = Object.keys(render).filter((name) => name.startsWith('render'));
    expect(templates.filter((name) => ![...covered, ...parts].includes(name))).toEqual([]);
  });

  it.each(Object.entries(PAGES))('%s has one main heading and skips no level', (_, html) => {
    const levels = tagsIn(html).flatMap(({ name }) => /^h([1-6])$/.exec(name)?.[1] ?? []);
    expect(levels.filter((level) => level === '1')).toHaveLength(1);
    levels.forEach((level, i) =>
      expect(Number(level), `heading ${i + 1} of ${levels.join(' ')}`).toBeLessThanOrEqual(
        Number(levels[i - 1] ?? 0) + 1,
      ),
    );
  });

  it.each(Object.entries(PAGES))('%s has unique ids, and names only ids that it has', (_, html) => {
    const all = tagsIn(html);
    const ids = all.flatMap(({ attributes }) => attributes.id ?? []);
    expect(ids).toEqual([...new Set(ids)]);
    const named = all.flatMap(({ attributes: a }) => [
      ...['for', 'aria-describedby', 'aria-labelledby'].flatMap((key) => a[key]?.split(' ') ?? []),
      ...(a.href?.startsWith('#') ? [a.href.slice(1)] : []),
    ]);
    expect(named.filter((id) => !ids.includes(id))).toEqual([]);
  });

  it.each(Object.entries(PAGES))('%s has a label for every field', (_, html) => {
    const all = tagsIn(html);
    const labels = all.flatMap(({ attributes }) => attributes.for ?? []);
    const unnamed = all.filter(({ name, attributes: { id, type, ...rest } }) => {
      if (!['input', 'select', 'textarea'].includes(name) || type === 'hidden') return false;
      // A box or a button to choose sits inside its label.
      if (type === 'checkbox' || type === 'radio') return false;
      return !rest['aria-label'] && !(id && labels.includes(id));
    });
    expect(unnamed).toEqual([]);
    for (const [choice] of html.matchAll(/.{0,60}<input type="(?:checkbox|radio)"/g))
      expect(choice).toMatch(/<label class="check"><input/);
  });
});

/** The ids of the fields that name a problem, with the text of the problem. */
function problemsByField(html: string): Record<string, string> {
  const problems = Object.fromEntries(
    [...html.matchAll(/<li id="(problem-\d+)">(.*?)<\/li>/g)].map(([, id = '', text = '']) => [
      id,
      text.replace(/&quot;/g, '"').replace(/&#39;/g, "'"),
    ]),
  );
  return Object.fromEntries(
    tagsIn(html).flatMap(({ attributes: a }) => {
      const found = (a['aria-describedby'] ?? '').split(' ').filter((id) => id in problems);
      expect(a['aria-invalid']).toBe(found.length ? 'true' : undefined);
      return found.length ? [[a.id, found.map((id) => problems[id]).join(' ')]] : [];
    }),
  );
}

describe('a problem in a form', () => {
  // The messages come from core, so a new wording there cannot untie them.
  it('is tied to its field in the editor', () => {
    const edit = (changed: Partial<typeof fields>, vocabulary = testVocabulary) => {
      const all = { ...fields, ...changed };
      const built = sourceFromForm(all, null, testConfig, vocabulary);
      if (built.ok) throw new Error('The form has no problem');
      return problemsByField(render.renderEditor(app, { ...editor, fields: all, ...built }));
    };
    const long = 'x'.repeat(301);
    expect(
      edit({
        title: '',
        placeType: 'castle',
        eventCategories: ['festival'],
        area: 'atlantis',
        addressLocality: long,
        addressPostalCode: long,
        lat: 'north',
        tags: 'no/tag',
        summary: long,
      }),
    ).toEqual({
      'f-title': 'title is required',
      'f-place-type': expect.stringContaining('place_type'),
      'f-event-category-1': expect.stringContaining('event_categories'),
      'f-event-category-2': expect.stringContaining('event_categories'),
      'f-event-category-3': expect.stringContaining('event_categories'),
      'f-area': expect.stringContaining('area'),
      'f-address-locality': expect.stringContaining('address locality'),
      'f-address-postal-code': expect.stringContaining('address postal_code'),
      'f-lat': expect.stringContaining('latitude'),
      'f-lng': expect.stringContaining('latitude'),
      'f-tags': expect.stringContaining('tags'),
      'f-summary': expect.stringContaining('summary'),
    });
    expect(Object.keys(edit({ type: 'castle' }))).toEqual(['f-type']);
    expect(edit({ type: 'topic', addressStreet: '1 Hill Street' })).toEqual({
      'f-address-street': 'address is only allowed on place pages',
    });
    expect(edit({ addressLocality: 'Elsewhere' })).toEqual({
      'f-address-street': 'address needs a street',
    });
    const outside = "location is outside this site's map bounds";
    expect(edit({ lat: '1', lng: '1' })).toEqual({ 'f-lat': outside, 'f-lng': outside });
    expect(edit({ placeType: 'restaurant', type: 'topic' })).toEqual({
      'f-place-type': 'place_type is only allowed on place pages',
    });
    expect(edit({ type: 'description', area: 'old-town' })).toEqual({
      'f-area': 'a description page cannot belong to an area',
    });
    expect(edit({ tags: Array.from({ length: 31 }, (_, i) => `tag-${i}`).join() })).toEqual({
      'f-tags': expect.stringMatching(/^a page can have at most/),
    });
    expect(edit({ body: 'x'.repeat(2_000_000) })).toEqual({
      'f-body': expect.stringMatching(/^The page is too long/),
    });

    /** The menus of a field share a problem. */
    const menus = (id: string, count: number, problem: string) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [
          `${id}-${i + 1}`,
          expect.stringMatching(problem) as string,
        ]),
      );
    const others = ['a', 'b', 'c', 'd'];
    const type = 'f-other-place-type';
    expect(edit({ otherPlaceTypes: ['park'] })).toEqual(menus(type, 3, 'needs a place_type'));
    expect(edit({ placeType: 'restaurant', otherPlaceTypes: others })).toEqual(
      menus(type, 4, '^a place can have at most'),
    );
    expect(edit({ type: 'event', eventCategories: others })).toEqual(
      menus('f-event-category', 4, '^an event can have at most'),
    );
  });

  it('is tied to its field if the page does not fit its address', () => {
    const check = (
      slug: string,
      type: 'topic' | 'description',
      extra: Partial<EditorView> = {},
    ) => {
      const page = { type, title: 'Another title', tags: [] };
      const errors = routesFor(testConfig).checkPage(slug, page, testVocabulary);
      return problemsByField(render.renderEditor(app, { ...editor, ...extra, slug, errors }));
    };
    expect(check('elm-park', 'description')).toEqual({
      'f-type': expect.stringMatching(/^type description is only for/),
    });
    expect(check('tags/dogs', 'topic', { entryName: 'dogs' })).toEqual({
      'f-type': expect.stringMatching(/its type must be description$/),
      'f-title': expect.stringMatching(/^the title of this page is/),
    });
  });

  it('is tied to its field in the vocabulary forms', () => {
    const add = (changed: Partial<typeof EMPTY_ENTRY_FORM>, vocabulary = testVocabulary) => {
      const form = { ...EMPTY_ENTRY_FORM, name: 'Kiosk', group: 'food-and-drink', ...changed };
      const result = entryFromForm('place-type', form, vocabulary, null);
      if (result.ok) throw new Error('The form has no problem');
      return problemsByField(newEntry({ form, errors: result.errors }));
    };
    const long = 'x'.repeat(101);
    expect(add({ name: '', group: '', plural: long, terms: long })).toEqual({
      'v-name': 'the name is required',
      'v-plural': expect.stringContaining('plural name'),
      'v-group': 'choose a group',
      'v-terms': expect.stringContaining('search word'),
    });
    expect(add({ slug: 'Not a slug' })).toEqual({
      'v-slug': expect.stringMatching(/^the slug must be/),
    });
    expect(add({ group: 'gone' })).toEqual({
      'v-group': 'the group is not in use: choose another',
    });
    expect(add({ terms: Array.from({ length: 51 }, (_, i) => `word ${i}`).join() })).toEqual({
      'v-terms': expect.stringMatching(/^a place type can have at most/),
    });
    expect(add({ schemaType: 'Castle', symbol: 'castle' })).toEqual({
      'v-schema-type': 'choose a type for search engines from the list',
      'v-symbol': 'choose a symbol from the list',
    });

    // A name can hold any words, also the words of a problem.
    for (const name of ['Park', 'search words', 'the group', 'is already in use as a name']) {
      const park = { ...entry('types/park'), name };
      const vocabulary = {
        ...testVocabulary,
        placeTypes: [...testVocabulary.placeTypes.filter((t) => t.slug !== 'park'), park],
      } as Vocabulary;
      expect(add({ name: 'Kiosk', slug: 'park' }, vocabulary), name).toEqual({
        'v-slug': expect.stringMatching(/^the slug "park" belongs to/),
      });
      expect(add({ name, slug: 'other' }, vocabulary), name).toEqual({
        'v-name': `"${name}" is already in use as a name: choose another`,
      });
    }

    const retire = (retireErrors: string[]) =>
      problemsByField(entryPage('types/park', testVocabulary, { retireErrors }));
    expect(retire([NO_CHOICE])).toEqual({ 'v-replacement': NO_CHOICE });
    const gone = retireProblems(testVocabulary, entry('types/park'), 'gone');
    expect(gone).toHaveLength(1);
    expect(retire(gone)).toEqual({ 'v-replacement': gone[0] });
  });

  it('is tied to its field in the forms for an account', () => {
    const send = (
      input: { trustLevel: string } | { status: string },
      reason: string,
      status: AccountDetails['status'] = 'active',
    ) => {
      const checked = checkAccountEdit({ ...sam, status }, input, reason);
      if (checked.ok) throw new Error('The form has no problem');
      const sent = { input, reason, version: '1', errors: checked.errors };
      return problemsByField(account({ account: { ...sam, status }, sent }));
    };
    const missing = expect.stringMatching(/^give a reason/) as string;
    const long = expect.stringMatching(/^a reason has at most/) as string;
    expect(send({ trustLevel: '' }, '')).toEqual({
      'a-role': 'choose a role',
      'a-role-reason': missing,
    });
    expect(send({ trustLevel: 'trusted' }, 'x'.repeat(501))).toEqual({
      'a-role': expect.stringMatching(/^this account has that role already/),
      'a-role-reason': long,
    });
    expect(send({ trustLevel: 'admin' }, 'Helps', 'suspended')).toEqual({
      'a-role': expect.stringMatching(/^a suspended account cannot get more rights/),
    });
    expect(send({ status: 'suspended' }, '')).toEqual({ 'a-status-reason': missing });
    expect(send({ status: 'active' }, 'x'.repeat(501), 'suspended')).toEqual({
      'a-status-reason': long,
    });
  });

  it('is tied to the only field of the sign-in forms', () => {
    expect(problemsByField(PAGES.renderSignIn!)).toEqual({ 'f-email': NO_EMAIL });
    // The address is right, so the field has no problem.
    const wait = 'Too many sign-in links were sent to this address in the last 15 minutes.';
    expect(problemsByField(render.renderSignIn(app, { next: '/', errors: [wait] }))).toEqual({});
    const verify = (errors: string[]) =>
      problemsByField(
        render.renderVerify(app, {
          token: 't',
          next: '/',
          email: 'a@b.example',
          newAccount: true,
          errors,
        }),
      );
    for (const name of ['', 'a\u200bb'])
      expect(verify(checkDisplayName(name))).toEqual({ 'f-name': checkDisplayName(name)[0] });
    expect(verify(['Something else went wrong.'])).toEqual({});
  });
});
