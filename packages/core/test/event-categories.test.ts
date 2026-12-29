import { describe, expect, it } from 'vitest';
import type { EntryData, PageSummary, Vocabulary } from '../src/index.js';
import {
  EMPTY_ENTRY_FORM,
  EMPTY_PAGE_FORM,
  Routes,
  currentEventCategories,
  describedEntry,
  entryFromForm,
  entrySuggestions,
  findEntry,
  formFromSource,
  formatPageSource,
  isValidPageSlug,
  linkedEntries,
  parsePageSource,
  planRender,
  planVocabularyRender,
  relabeledEntries,
  retireProblems,
  sourceFromForm,
  validateVocabulary,
  vocabularyFromSeed,
  withEntry,
  withMoved,
  withRetired,
} from '../src/index.js';
import { testConfig, testVocabulary } from '../src/testing/index.js';

const routes = new Routes(testConfig);
const entry = (slug: string, v: Vocabulary = testVocabulary) =>
  (findEntry(v, slug) as { entry: EntryData }).entry;
const retired = withRetired(testVocabulary, entry('events/meeting'), 'festival');

const parse = (yaml: string, vocabulary = testVocabulary) =>
  parsePageSource(`---\ntitle: Fair\n${yaml}\n---\n\nText`, testConfig, vocabulary);

describe('event_categories in a page source', () => {
  it('reads them as a sorted set on events and event series, and writes them back', () => {
    for (const type of ['event', 'event-series']) {
      const parsed = parse(`type: ${type}\nevent_categories: [meeting, festival, meeting]`);
      if (!parsed.ok) throw new Error(parsed.errors.join());
      const { frontmatter, body } = parsed.value;
      expect(frontmatter.eventCategories).toEqual(['festival', 'meeting']);
      expect(
        parsePageSource(formatPageSource(frontmatter, body), testConfig, testVocabulary),
      ).toEqual(parsed);
    }
    const none = parse('type: event\nevent_categories: []');
    expect(none.ok && none.value.frontmatter).not.toHaveProperty('eventCategories');
  });

  it.each([
    [
      'type: topic\nevent_categories: [festival]',
      'event_categories is only allowed on event pages',
    ],
    [
      'type: event\nevent_categories: festival',
      'event_categories must be a list of event categories',
    ],
    ['type: event\nevent_categories: [1]', 'event_categories must be a list of event categories'],
    ['type: event\nevent_categories: [a, b, c, d]', 'an event can have at most 3 event categories'],
    [
      'type: event\nevent_categories: [x]',
      `event_categories "x" is not in this site's event categories`,
    ],
  ])('refuses %j', (yaml, error) => {
    expect(parse(yaml)).toEqual({ ok: false, errors: [error] });
  });

  it('accepts a retired category, because the text of an author never changes', () => {
    expect(parse('type: event\nevent_categories: [meeting]', retired).ok).toBe(true);
  });

  it('go through the form, which keeps the YAML of the same set', () => {
    const source =
      '---\ntitle: Fair\ntype: event\nevent_categories: [meeting, festival]\n---\n\nText';
    const fields = formFromSource(source);
    expect(fields.eventCategories).toEqual(['meeting', 'festival']);
    const same = { ...fields, eventCategories: ['festival', '', 'meeting'] };
    expect(sourceFromForm(same, source, testConfig, testVocabulary)).toEqual({ ok: true, source });
    const fewer = { ...fields, eventCategories: ['', 'festival'] };
    const result = sourceFromForm(fewer, source, testConfig, testVocabulary);
    expect(result.ok && result.source).toContain('event_categories:\n  - festival\n');
    expect(EMPTY_PAGE_FORM.eventCategories).toEqual([]);
  });
});

describe('event categories in the vocabulary', () => {
  it('come from the seed, in order, since the engine has none', () => {
    expect(vocabularyFromSeed().eventCategories).toEqual([]);
    const eventCategories = [
      { slug: 'sports', name: 'Sport' },
      { slug: 'arts', name: 'Arts', plural: 'Arts' },
    ];
    expect(vocabularyFromSeed({ eventCategories }).eventCategories).toEqual(eventCategories);
    expect(() =>
      vocabularyFromSeed({ eventCategories: [eventCategories[0]!, eventCategories[0]!] }),
    ).toThrow('event category "sports" appears more than once');
  });

  it('have a slug space of their own, and their path is reserved', () => {
    const sameSlug = { ...testVocabulary, eventCategories: [{ slug: 'park', name: 'Park day' }] };
    expect(validateVocabulary(sameSlug)).toEqual([]);
    expect(isValidPageSlug('events')).toBe(false);
    expect(describedEntry(testVocabulary, 'events/festival')?.kind).toBe('event-category');
    expect(describedEntry(testVocabulary, 'events/nothing')).toBeUndefined();
  });

  it('have an index and a listing, also as the target of a link', () => {
    expect(routes.targetFromPath('/events')).toEqual({ kind: 'event-category-index' });
    const target = { kind: 'event-category' as const, slug: 'festival' };
    expect(routes.targetFromPath('/events/festival')).toEqual(target);
    expect(routes.pageTarget('events/festival')).toEqual(target);
    expect(routes.descriptionSlugOf(target)).toBe('events/festival');
    expect(linkedEntries(routes, retired)('events/meeting')).toEqual({
      path: '/events/festival',
      name: 'Festival',
    });
    expect(routes.replacementPath({ kind: 'event-category', slug: 'meeting' }, retired)).toBe(
      '/events/festival',
    );
  });

  it('resolve through replacements, each once, in the order of the page', () => {
    const slugs = (v: Vocabulary, page?: string[]) =>
      currentEventCategories(v, page).map((e) => e.slug);
    expect(slugs(testVocabulary, ['meeting', 'gone', 'festival'])).toEqual(['meeting', 'festival']);
    expect(slugs(retired, ['festival', 'meeting'])).toEqual(['festival']);
    expect(slugs(testVocabulary)).toEqual([]);
  });

  it('change like any other entry, with the right article in a message', () => {
    const form = { ...EMPTY_ENTRY_FORM, name: 'Sale' };
    const added = entryFromForm('event-category', form, testVocabulary, null);
    if (!added.ok) throw new Error(added.errors.join());
    const more = withEntry(testVocabulary, added.entry);
    expect(more.eventCategories.map((e) => e.slug)).toEqual(['festival', 'meeting', 'sale']);
    const moved = withMoved(more, added.entry, 'up');
    expect(moved?.eventCategories.map((e) => e.slug)).toEqual(['festival', 'sale', 'meeting']);
    expect(retireProblems(testVocabulary, entry('events/meeting'), 'park')).toEqual([
      'choose an event category that is in use as the replacement',
    ]);
  });

  it('are suggested to authors with the names they replace', () => {
    const found = entrySuggestions(retired, new Map()).filter((e) => e.path.startsWith('events/'));
    expect(found).toEqual([
      { path: 'events/festival', name: 'Festival', terms: ['Public meeting'] },
    ]);
  });
});

describe('render plans with event categories', () => {
  const fair: PageSummary = {
    slug: 'fair',
    title: 'Fair',
    type: 'event',
    eventCategories: ['festival'],
    tags: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const plan = (after: Vocabulary) => {
    const relabeled = relabeledEntries(testVocabulary, after);
    const entries = new Map(
      relabeled.map((slug) => [slug, { linkedFrom: [], linksTo: [], tags: [], photos: [] }]),
    );
    return planVocabularyRender(routes, {
      before: testVocabulary,
      after,
      pages: [fair],
      photoIds: [],
      entries,
    }).map((t) => routes.targetPath(t));
  };

  it('render the old and the new listing, and the index, when an event moves', () => {
    const paths = (before: PageSummary, after: PageSummary) =>
      planRender(routes, testVocabulary, {
        slug: 'fair',
        before,
        after,
        linksBefore: [],
        linksAfter: [],
        linkedFrom: [],
        photosBefore: [],
        photosAfter: [],
      }).map((t) => routes.targetPath(t));
    expect(paths(fair, { ...fair, eventCategories: ['meeting'] })).toEqual([
      '/fair',
      '/',
      '/recent',
      '/events/festival',
      '/events/meeting',
      '/events',
    ]);
    expect(paths(fair, fair)).not.toContain('/events');
  });

  it('render the events, the listing, the index and the home page after a new name', () => {
    const paths = plan(withEntry(testVocabulary, { ...entry('events/festival'), name: 'Fete' }));
    expect(paths.sort()).toEqual(['/', '/events', '/events/festival', '/fair', '/recent']);
  });

  it('render only the lists after a new order, because a page keeps its own', () => {
    const moved = withMoved(testVocabulary, entry('events/meeting'), 'up');
    expect(plan(moved ?? testVocabulary).sort()).toEqual(['/', '/events']);
  });
});
