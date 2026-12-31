import type { EntryData, Vocabulary } from '@local-gazetteer/core';
import {
  DEFAULT_VOCABULARY,
  EMPTY_ENTRY_FORM,
  EMPTY_VOCABULARY,
  findEntry,
  formFromEntry,
  withEntry,
  withRetired,
} from '@local-gazetteer/core';
import { testVocabulary } from '@local-gazetteer/core/testing';
import { describe, expect, it } from 'vitest';
import type { AppContext, EntryView } from '../src/index.js';
import {
  NO_REPLACEMENT,
  renderDefaults,
  renderEmptyListing,
  renderEntry,
  renderTags,
  renderVocabulary,
} from '../src/index.js';
import { ctx as readingCtx, summaries } from './fixtures.js';

const ctx: AppContext = {
  ...readingCtx,
  account: { displayName: 'Dot', canReview: true },
  csrfToken: 'token-1',
};
const entry = (slug: string, v: Vocabulary = testVocabulary) =>
  (findEntry(v, slug) as { entry: EntryData }).entry;
const retired = withRetired(testVocabulary, entry('areas/old-town'), 'riverside');

const view = (slug: string, vocabulary = testVocabulary, extra: Partial<EntryView> = {}) => {
  const found = findEntry(vocabulary, slug);
  if (!found) throw new Error(slug);
  return renderEntry(ctx, {
    kind: found.entry.kind,
    entry: found.entry,
    ...(found.retired ? { retired: found.retired } : {}),
    ...(found.unapproved ? { unapproved: found.unapproved } : {}),
    version: 'v1',
    form: formFromEntry(found.entry),
    vocabulary,
    uses: 2,
    errors: [],
    ...extra,
  });
};

describe('renderVocabulary', () => {
  const render = (vocabulary = testVocabulary, waiting = 0) =>
    renderVocabulary(ctx, { vocabulary, uses: new Map([['types/park', 1]]), pages: [], waiting });

  it('lists every entry with its pages and with buttons that stop at the ends', () => {
    const out = render();
    expect(out).toContain('<h1>Neighborhoods, place types and event categories</h1>');
    expect(out).toContain('<a href="/admin/vocabulary/types/park">Park</a>');
    expect(out).toContain('<span class="count">1 page</span>');
    expect(out).toContain(
      'value="up areas/old-town" disabled>Move up<span class="visually-hidden"> Old Town</span></button>',
    );
    expect(out).toContain(
      'value="down areas/old-town">Move down<span class="visually-hidden"> Old Town</span></button>',
    );
    expect(out).toContain('name="csrf" value="token-1"');
    expect(out).toContain('Add from the standard list');
    expect(out).not.toContain('Not in use');
    expect(out).not.toContain('Every change is saved');
  });

  it('counts the places of a group, and a page with two of its types once', () => {
    const cafe = { slug: 'cafe', name: 'Café', group: 'food-and-drink', terms: [] };
    const place = (slug: string, placeType: string, otherPlaceTypes: string[] = []) => ({
      ...summaries[0]!,
      slug,
      placeType,
      otherPlaceTypes,
    });
    const out = renderVocabulary(ctx, {
      vocabulary: { ...testVocabulary, placeTypes: [...testVocabulary.placeTypes, cafe] },
      uses: new Map(),
      pages: [place('a', 'restaurant', ['cafe']), place('b', 'cafe'), place('c', 'park')],
      waiting: 0,
    });
    const row = (group: string) => out.split(`<li id="types/${group}">`)[1]!.split('</div>')[0]!;
    expect(row('food-and-drink')).toContain('<span class="count">2 places</span>');
    expect(row('parks-and-outdoors')).toContain('<span class="count">1 place</span>');
    expect(render()).toContain('<span class="count">0 places</span>');
  });

  it('lists retired entries with their replacement', () => {
    const out = render(retired);
    expect(out).toContain('<h2>Not in use</h2>');
    expect(out).toContain('neighborhood, replaced by Riverside');
  });

  it('says how many pages still wait, with a button to continue', () => {
    expect(render(testVocabulary, 1)).toContain('One page still shows the old version.');
    const out = render(testVocabulary, 1200);
    expect(out).toContain('1,200 pages still show the old version.');
    expect(out).toContain('The site updates them automatically, usually within an hour.');
    expect(out).toContain('action="/admin/vocabulary/render"');
  });

  it('explains an empty vocabulary, and offers no defaults when it has them all', () => {
    const out = render(EMPTY_VOCABULARY);
    expect(out).toContain('No neighborhoods yet.');
    expect(out).toContain('No groups yet.');
    expect(render(DEFAULT_VOCABULARY)).not.toContain('Add from the standard list');
  });
});

describe('renderEntry', () => {
  it('shows a new entry with an address field and no retirement', () => {
    const out = renderEntry(ctx, {
      kind: 'area',
      entry: null,
      version: '',
      form: { ...EMPTY_ENTRY_FORM, name: '"><b>' },
      vocabulary: testVocabulary,
      uses: 0,
      errors: ['the name is <bad>'],
    });
    expect(out).toContain('<h1>Add a neighborhood</h1>');
    expect(out).toContain('action="/admin/vocabulary/new/area"');
    expect(out).toContain('id="v-slug"');
    expect(out).toContain('value="&quot;&gt;&lt;b&gt;"');
    expect(out).toContain('the name is &lt;bad&gt;');
    expect(out).not.toContain('Stop using');
    expect(out).not.toContain('\\n');
  });

  it('shows the fields of a place type, and never offers it as its own replacement', () => {
    const out = view('types/park');
    expect(out).toContain('<option value="parks-and-outdoors" selected>');
    expect(out).toContain('green</textarea>');
    expect(out).toContain('name="version" value="v1"');
    expect(out).toContain('2 pages name it.');
    expect(out).toContain('<option value="restaurant">Restaurant</option>');
    expect(out).not.toContain('<option value="park">');
    expect(out).toContain('<option value="" selected>Choose one</option>');
    expect(out).toContain('href="/edit/types/park"');
  });

  it('names the place types that keep a group in use', () => {
    const out = view('types/food-and-drink');
    expect(out).toContain('First move or stop using');
    expect(out).toContain('<a href="/admin/vocabulary/types/restaurant">Restaurant</a>');
    expect(out).not.toContain('v-replacement');
  });

  it('offers to use a retired entry again, or to change its replacement', () => {
    const out = view('areas/old-town', retired);
    expect(out).toContain('Save and use again');
    expect(out).toContain('<a href="/admin/vocabulary/areas/riverside">Riverside</a>');
    expect(out).toContain('<option value="riverside" selected>');
    expect(out).not.toContain('View the listing');
    const none = withRetired(testVocabulary, entry('areas/old-town'), null);
    const alone = view('areas/old-town', none, { uses: 1 });
    expect(alone).toContain('so its listing is gone');
    expect(alone).toContain(`<option value="${NO_REPLACEMENT}" selected>`);
    expect(alone).toContain('One page names it.');
  });

  it('asks for another group when the group of a retired place type is retired too', () => {
    const v = withRetired(
      withRetired(testVocabulary, entry('types/park'), null),
      entry('types/parks-and-outdoors'),
      null,
    );
    expect(view('types/park', v)).toContain('<option value="" selected>Choose a group</option>');
  });

  it('keeps the choice and shows the problems of the retire form', () => {
    const out = view('types/park', testVocabulary, {
      replacement: 'restaurant',
      retireErrors: ['no'],
    });
    expect(out).toContain('<option value="restaurant" selected>');
    expect(out).toContain('<li id="problem-1">no</li>');
  });
});

describe('renderDefaults', () => {
  it('offers the missing defaults under their groups, and keeps the choice', () => {
    const out = renderDefaults(ctx, {
      vocabulary: testVocabulary,
      chosen: new Set(['library']),
      errors: ['pick'],
    });
    expect(out).toContain('<legend>Food and drink</legend>');
    expect(out).toContain('value="civic-and-community"> Add this group');
    expect(out).toContain('value="library" checked> Library');
    expect(out).not.toContain('value="restaurant"');
    expect(out).toContain('<li id="problem-1">pick</li>');
  });

  it('says so when nothing is missing', () => {
    const out = renderDefaults(ctx, {
      vocabulary: DEFAULT_VOCABULARY,
      chosen: new Set(),
      errors: [],
    });
    expect(out).toContain('has every group and place type');
    expect(out).not.toContain('<form class="form"');
  });
});

describe('other pages', () => {
  it('offer a description on the 404 page of a listing with no pages', () => {
    const out = renderEmptyListing(readingCtx, '/types/park', {
      name: 'Parks',
      storageSlug: 'types/park',
    });
    expect(out).toContain('<h1>Parks</h1>');
    expect(out).toContain('href="/edit/types/park"');
  });
});

describe('tags', () => {
  const vocabulary: Vocabulary = {
    ...testVocabulary,
    retired: [{ kind: 'tag', slug: 'hounds', name: 'hounds', replacement: 'dogs' }],
    unapprovedTags: [
      { slug: 'cats', name: '<cats>', status: 'proposed' },
      { slug: 'spam', name: 'spam', status: 'rejected' },
    ],
  };
  const render = (v: Vocabulary, errors: string[] = []) =>
    renderTags(ctx, {
      vocabulary: v,
      uses: new Map([['tags/cats', 2]]),
      waiting: 3,
      examples: new Map([['tags/cats', [{ slug: 'barn', title: 'The Barn' }]]]),
      errors,
    });

  it('list the proposed ones first, with buttons and the pages that name them', () => {
    const out = render(vocabulary, ['oops']);
    expect(out).toContain('value="approve cats" aria-label="Approve &lt;cats&gt;"');
    expect(out).toContain('value="reject cats"');
    // A moderator who doesn't know what an alias is can still use another tag.
    expect(out).toContain(
      '<a class="button" href="/admin/vocabulary/tags/cats#use-another-tag">Use another tag<span class="visually-hidden"> instead of &lt;cats&gt;</span></a>',
    );
    expect(out).toContain('On <a href="/barn">The Barn</a>');
    expect(out).toContain('tag, replaced by dogs');
    expect(out).toContain('<h2>Rejected</h2>');
    expect(out).toContain('oops');
    expect(out).toContain('name="list" value="/admin/vocabulary/tags"');
    expect(out).toContain('<h2>Waiting for review</h2>');
    expect(out.indexOf('Waiting for review')).toBeLessThan(out.indexOf('In use'));
  });

  it('say so when nothing waits', () => {
    const out = render(EMPTY_VOCABULARY);
    expect(out).toContain('No new tags.');
    expect(out).toContain('No tags yet.');
    expect(out).not.toContain('<h2>Rejected</h2>');
  });

  it('stay out of the overview of areas and place types', () => {
    const out = renderVocabulary(ctx, { vocabulary, uses: new Map(), pages: [], waiting: 0 });
    expect(out).not.toContain('hounds');
    expect(out).not.toContain('spam');
  });

  it('have a page that approves, aliases or rejects', () => {
    const proposed = view('tags/cats', vocabulary);
    expect(proposed).toContain('This tag is waiting for review. 2 pages name it');
    expect(proposed).toContain('>Approve</button>');
    expect(proposed).toContain('None, reject the tag');
    expect(proposed).toContain('<section id="use-another-tag">');
    expect(proposed).toContain('<option value="dogs">dogs</option>');
    expect(proposed).not.toContain('Plural name');
    expect(proposed).not.toContain('View the listing');
    const rejected = view('tags/spam', vocabulary);
    expect(rejected).toContain('This tag was rejected.');
    expect(rejected).toContain(`value="${NO_REPLACEMENT}" selected`);
    expect(view('tags/dogs', vocabulary)).toContain('Stop using dogs');
    expect(view('tags/dogs', vocabulary)).not.toContain('use-another-tag');
  });
});

describe('event categories and types for search engines', () => {
  it('have a section in the overview, and no order buttons that lead nowhere', () => {
    const out = renderVocabulary(ctx, {
      vocabulary: testVocabulary,
      uses: new Map(),
      pages: [],
      waiting: 0,
    });
    expect(out).toContain('<h2>Event categories</h2>');
    expect(out).toContain('href="/admin/vocabulary/new/event-category">Add an event category</a>');
    expect(out).toContain(
      'value="up events/meeting">Move up<span class="visually-hidden"> Public meeting</span>',
    );
    const none = { ...testVocabulary, eventCategories: [] };
    expect(
      renderVocabulary(ctx, { vocabulary: none, uses: new Map(), pages: [], waiting: 0 }),
    ).toContain('No event categories yet.');
  });

  it('offers the Schema.org types only for a place type, with the stored one selected', () => {
    const out = view('types/park');
    expect(out).toContain('<option value="Park" selected>Park</option>');
    expect(out).toContain('<option value="BarOrPub">Bar or pub</option>');
    expect(view('types/restaurant')).toContain('<option value="" selected>Place</option>');
    expect(view('events/festival')).not.toContain('name="schema_type"');
    expect(view('events/festival')).toContain('name="plural"');
  });

  it('offers the symbols for a group and a place type, with the stored one chosen', () => {
    expect(view('types/park')).toContain('name="symbol" value="" checked>');
    const water = withEntry(testVocabulary, { ...entry('types/park'), symbol: 'water' });
    const out = view('types/park', water);
    expect(out).toMatch(/name="symbol" value="water" checked> <svg[^\n]*symbol--water/);
    expect(out.match(/ checked>/g)).toHaveLength(1);
    expect(view('types/food-and-drink')).toContain('name="symbol"');
    expect(view('areas/old-town')).not.toContain('name="symbol"');
  });
});
