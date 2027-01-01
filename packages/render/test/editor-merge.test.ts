import type { FieldConflict, PageFormFields, TextConflict } from '@local-gazetteer/core';
import { EMPTY_PAGE_FORM, diffHunks, diffLines } from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import type { AppContext, EditorMerge, EditorView } from '../src/index.js';
import { photoInText, renderEditor } from '../src/index.js';
import { ctx as readingCtx, photo } from './fixtures.js';

// The changes of someone else in the editor (decision 0035).

const ctx: AppContext = {
  ...readingCtx,
  account: { displayName: 'Sam', canReview: false },
  csrfToken: 'token',
};
const fields: PageFormFields = { ...EMPTY_PAGE_FORM, title: 'Elm Park', type: 'topic' };
const merged: EditorMerge = {
  people: ['Dot <3'],
  since: 'opened',
  hunks: diffHunks(diffLines('old', 'new')),
  conflicts: [],
};
const textConflict: TextConflict = {
  id: 't-1',
  before: ['Before.'],
  theirs: ['Theirs <b>.'],
  mine: [],
  both: null,
  section: null,
  isReference: false,
};

const show = (merge: Partial<EditorMerge>, view: Partial<EditorView> = {}) =>
  renderEditor(ctx, {
    slug: 'elm-park',
    pagePath: '/elm-park',
    currentTitle: 'Elm Park',
    vocabulary: readingCtx.vocabulary,
    fields,
    baseRevisionId: 'rev-1',
    editSummary: '',
    errors: [],
    unsaved: true,
    merge: { ...merged, ...merge },
    ...view,
  });

describe('a form with the changes of everyone', () => {
  it('says who changed the page and what, and that nothing is published yet', () => {
    const out = show({});
    expect(out).toContain('<h2>Dot &lt;3 changed this page while you were editing</h2>');
    expect(out).toContain('Your changes and theirs are both in the text below.');
    expect(out).toContain('<h3>What Dot &lt;3 changed</h3>');
    expect(out).toContain('<ins>new</ins>');
    expect(out).toContain(' data-merged>');
    expect(out).not.toContain('value="combine"');
  });

  it('has words for several people, for the author alone and for an edit that was sent', () => {
    expect(show({ people: ['Dot', 'Kim'] })).toContain('<h2>Dot and Kim changed this page');
    expect(show({ people: ['Dot', 'Kim', 'Ron'] })).toContain('<h2>Dot, Kim and others changed');
    const own = show({ people: [] });
    expect(own).toContain('<h2>You changed this page while you were editing</h2>');
    expect(own).toContain('The changes from both of your edits are in the text below.');
    const sent = show({ since: 'sent', isOpening: true });
    expect(sent).toContain('changed this page after you sent your edit');
    expect(sent).toContain('then publish it again.');
    expect(sent).not.toContain('role="alert"');
  });

  it('leaves the focus to a problem', () => {
    const out = show({}, { errors: ['a page can have at most 30 tags'] });
    expect(out.match(/ autofocus/g)).toHaveLength(1);
    expect(out).toContain('<section class="notice notice--warning" role="alert">');
  });

  it('names the references with another name or without a source', () => {
    expect(show({ renamed: [{ from: '3', to: '4' }] })).toContain(
      'a new reference called <code>[^3]</code>, so yours is <code>[^4]</code> now.',
    );
    const two = [
      { from: '3', to: '4' },
      { from: 'a', to: 'a-2' },
    ];
    expect(show({ renamed: two })).toContain(
      '<code>[^3]</code> is <code>[^4]</code> now, <code>[^a]</code> is <code>[^a-2]</code> now.',
    );
    expect(show({ lost: ['1'] })).toContain('where <code>[^1]</code> comes from.');
    expect(show({ lost: ['1', '2', '3'] })).toContain(
      'where <code>[^1]</code>, <code>[^2]</code> and <code>[^3]</code> come from.',
    );
  });

  it('names the references that can have the wrong source', () => {
    expect(show({ unclear: ['1'] })).toContain('<p>Check <code>[^1]</code>. Your choices');
    expect(show({ unclear: ['1'] })).toContain('different sources for it,');
    expect(show({ unclear: ['1', '2'] })).toContain('different sources for them,');
  });

  it('names the fields that the kind of page can’t have', () => {
    const all = {
      ...fields,
      placeType: 'park',
      otherPlaceTypes: ['restaurant'],
      former: 'true',
      addressStreet: '1 Elm Street',
      eventCategories: ['festival'],
    };
    const out = show({}, { fields: all });
    expect(out).toContain(
      '“Topic” pages don’t have these fields, so publishing leaves them out: Place type, Also listed as, “This place has closed or is gone”, Street address, Event categories.',
    );
    expect(show({})).not.toContain('publishing leaves them out');
  });
});

describe('the choices', () => {
  const field = (
    name: FieldConflict['field'],
    theirs: Partial<PageFormFields>,
    mine: Partial<PageFormFields> = {},
  ): FieldConflict => ({
    id: `${name}-1`,
    field: name,
    theirs: { ...fields, ...theirs },
    mine: { ...fields, ...mine },
  });

  it('show both versions of a text, and how it was', () => {
    const out = show({ conflicts: [{ ...textConflict, both: ['x'] }] });
    expect(out).toContain('You both changed the same part of the page.');
    expect(out).toContain('<legend>Text at the top of the page</legend>');
    expect(out).toContain('<li class="diff-same">Theirs &lt;b&gt;.</li>');
    expect(out).toContain('<p class="empty">No text</p>');
    expect(out).toContain('<summary>How it was before</summary>');
    expect(out).toContain('value="both"');
    expect(out).toContain('>Use my choice</button>');
    expect(out).not.toContain(' data-merged');
  });

  it('leave out “both” and “before” where there is none, and explain a reference', () => {
    const out = show({
      conflicts: [{ ...textConflict, before: [''], section: 'Hours', isReference: true }],
    });
    expect(out).toContain('<legend>Text below “Hours”</legend>');
    expect(out).toContain('One of you changed this reference');
    expect(out).not.toContain('value="both"');
    expect(out).not.toContain('How it was before');
  });

  it('keep what the author chose, also where the form can’t show it', () => {
    const choices = { 't-1': 'theirs' } as const;
    const two = [textConflict, { ...textConflict, id: 't-2' }];
    const out = show({ conflicts: two, isIncomplete: true }, { choices });
    expect(out).toContain('name="choice_t-1" value="theirs" checked');
    expect(out).toContain('Choose a version for every part. At least one is missing.');
    expect(out).toContain('<legend>2 of 2: ');
    expect(out).toContain('>Use my choices</button>');
    expect(show({ conflicts: [textConflict], isIncomplete: true })).toContain(
      'Choose a version first.',
    );
    const closed = renderEditor(ctx, {
      slug: 'elm-park',
      pagePath: '/elm-park',
      currentTitle: null,
      vocabulary: readingCtx.vocabulary,
      fields,
      baseRevisionId: null,
      editSummary: '',
      errors: [],
      choices,
    });
    expect(closed).toContain('<input type="hidden" name="choice_t-1" value="theirs">');
  });

  it('speak of two versions of one author, and of several other people', () => {
    const own = show({ people: [], conflicts: [textConflict] });
    expect(own).toContain('Both of your edits changed the same part');
    expect(own).toContain('Use the version on the page');
    expect(own).toContain('Use the version in this form');
    const many = show({ people: ['Dot', 'Kim'], conflicts: [textConflict] });
    expect(many).toContain('You and the others changed the same part');
    expect(many).toContain('Use their version');
  });

  it.each<[FieldConflict, string, string, string]>([
    [field('title', { title: 'A <b>' }), 'Title', 'A &lt;b&gt;', 'Elm Park'],
    [field('type', { type: 'place' }), 'Kind of page', 'Place', 'Topic'],
    [field('type', { type: 'castle' }), 'Kind of page', 'castle', 'Topic'],
    [field('placeType', { placeType: 'park' }), 'Place type', 'Park', ''],
    [field('placeType', { placeType: 'castle' }), 'Place type', 'castle', ''],
    [field('area', { area: 'old-town' }), 'Neighborhood', 'Old Town', ''],
    [
      field('former', { type: 'place', former: 'true' }),
      'This place has closed or is gone',
      'Checked',
      'Not checked',
    ],
    [
      field('former', { type: 'event-series', former: 'true' }),
      'This event no longer takes place',
      'Checked',
      'Not checked',
    ],
    [
      field('address', { addressStreet: '1 Elm Street', addressPostalCode: '00000' }),
      'Street address',
      '1 Elm Street, 00000',
      '',
    ],
    [
      field('location', { lat: '40', lng: '-100' }),
      'Latitude and longitude',
      'Latitude 40, longitude -100',
      '',
    ],
    [field('mainPhoto', { mainPhoto: '/media/x' }), 'Main photo', '/media/x', ''],
    [field('summary', { summary: 'A park.' }), 'Summary', 'A park.', ''],
  ])('show a field in the words of the form (%#)', (conflict, legend, theirs, mine) => {
    const out = show({ conflicts: [conflict] });
    const nothing = '<span class="empty">Nothing</span>';
    expect(out).toContain(`<legend>${legend}</legend>`);
    expect(out).toContain(`<div id="merge-1-theirs"><p>${theirs}</p></div>`);
    expect(out).toContain(`<div id="merge-1-mine"><p>${mine || nothing}</p></div>`);
  });

  it('show the picture of a main photo that the form knows', () => {
    const conflict = field('mainPhoto', { mainPhoto: `/media/${photo.id}` });
    const photos = [{ id: photo.id, found: photoInText(photo, null) }];
    const out = show({ conflicts: [conflict] }, { takesPhotos: true, photos });
    expect(out.split('id="merge-1-theirs"')[1]?.split('</div>')[0]).toContain('<picture>');
  });
});
