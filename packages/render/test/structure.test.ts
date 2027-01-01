import type {
  AccountDetails,
  AddedAccount,
  EntryData,
  PhotoFormFields,
  QuestionFormFields,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  EMPTY_ENTRY_FORM,
  EMPTY_PAGE_FORM,
  EMPTY_PHOTO_FORM,
  EMPTY_QUESTION_FORM,
  PAGE_TYPES,
  PHOTO_FILE_PROBLEMS,
  PHOTO_STATUSES,
  SECTION_ID_PREFIX,
  checkAccountEdit,
  checkDisplayName,
  checkNewAccount,
  checkPasskeyName,
  checkHiding,
  checkReason,
  checkOptionalReason,
  checkPhotoCorrectionForm,
  checkPhotoForm,
  photoFormOf,
  checkProtectionEdit,
  checkAnswer,
  checkQuestionForm,
  checkReport,
  diffHunks,
  diffLines,
  entryFromForm,
  findEntry,
  isReservedSectionId,
  formFromEntry,
  answerActions,
  questionActions,
  renderMarkdown,
  renderPhotos,
  retireProblems,
  routesFor,
  sourceFromForm,
  withRetired,
} from '@local-gazetteer/core';
import { testConfig, testVocabulary } from '@local-gazetteer/core/testing';
import { describe, expect, it } from 'vitest';
import type {
  AccountAdminView,
  AccountsView,
  AppContext,
  EditorView,
  EntryView,
  HideVersionView,
} from '../src/index.js';
import * as render from '../src/index.js';
import {
  ctx,
  diner,
  brokenLink,
  moderation,
  oldTown,
  ownAccount,
  ownEdit,
  deletedPhoto,
  siteUpdate,
  photo,
  answer,
  question,
  recent,
  reportGroups,
  summaries,
  waitingPhoto,
} from './fixtures.js';

// The structure that a screen reader depends on, for every page that the engine renders. The
// end-to-end tests check the pages of Anytown, which do not have every state.

const app: AppContext = {
  ...ctx,
  account: { displayName: 'Dot', canReview: true },
  csrfToken: 'token-1',
};
/** On a page under `/admin`, which has the menu. */
const moderator: AppContext = { ...app, moderation };
const { html: bodyHtml, hasText } = renderMarkdown(
  '# A main heading\n\n## Below it\n\n[[#Main]] and [[#Below it]].[^1]\n\n## Main\n\n[^1]: A note.',
  { siteOrigin: testConfig.site.origin },
);
const page = {
  page: { ...diner, address: { street: '1 Hill Street' } },
  bodyHtml,
  hasText,
  backlinks: [{ slug: 'elm-park', title: 'Elm Park' }],
};
const described = { page: oldTown, bodyHtml, hasText, backlinks: [] };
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
  takesPhotos: true,
  slug: 'luckys-diner',
  pagePath: '/luckys-diner',
  currentTitle: "Lucky's Diner",
  vocabulary: testVocabulary,
  fields,
  baseRevisionId: 'rev-1',
  editSummary: '',
  errors: [],
};
const openMerge: NonNullable<EditorView['merge']> = {
  people: ['Dot'],
  since: 'opened',
  hunks,
  conflicts: [
    { id: 'title-1', field: 'title', theirs: fields, mine: { ...fields, title: 'Diner' } },
    {
      id: 'a-1',
      before: ['Before'],
      theirs: ['Theirs', '', 'More'],
      mine: ['Mine'],
      both: ['Theirs', '', 'More', '', 'Mine'],
      section: 'Hours',
      isReference: false,
    },
  ],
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
/** A page with the photo. */
const photoUser = { slug: 'luckys-diner', title: 'Diner' };
const inText = renderPhotos([photo.id, waitingPhoto.id], {
  siteOrigin: 'https://anytown.example',
  photo: (id) =>
    id === photo.id
      ? render.photoInText(photo, null)
      : render.photoInText(waitingPhoto, { id: 'u', trustLevel: 'trusted' }),
});
const reviewed = {
  revision,
  title: 'Diner',
  pagePath: '/luckys-diner',
  hunks,
  photos: { main: render.photoInText(photo, null, 'main'), inText },
};

const hiding: HideVersionView = {
  slug: 'luckys-diner',
  title: 'Diner',
  pagePath: '/luckys-diner',
  revision,
  isCurrent: false,
  offered: [
    { ...revision, isTicked: true },
    { ...revision, id: 'rev-3', status: 'pending', isTicked: false },
  ],
  alreadyHidden: [{ ...revision, id: 'rev-4', summary: null, hidden: true }],
  linesOnPage: { kind: 'lines', lines: ['Open all day.'] },
  state: 'a',
  changes: [],
};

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

const photoForm = (sent: Partial<PhotoFormFields>) => {
  const all = { ...EMPTY_PHOTO_FORM, ...sent };
  const result = checkPhotoForm(all, undefined);
  return render.renderPhotoForm(app, {
    isOn: true,
    fields: all,
    errors: ['Choose a photo.', ...(result.ok ? [] : result.errors)],
  });
};
const questionForm = (sent: Partial<QuestionFormFields>) => {
  const all = { ...EMPTY_QUESTION_FORM, ...sent };
  const result = checkQuestionForm(all, ['Hours']);
  return render.renderAskQuestion(app, {
    page: diner,
    sections: ['Hours'],
    fields: all,
    errors: result.ok ? [] : result.errors,
  });
};
const reportedPage = reportGroups[0]!;
const emptyReport = checkReport({ reason: '', text: '' });
const reportErrors = emptyReport.ok ? [] : emptyReport.errors;
const waitingQuestion = { ...question, id: 'f'.repeat(32), status: 'waiting' } as const;
const NO_REPLIES = { answers: [], edits: [] };
const edit = { revisionId: 'rev-1', authorName: 'Sam', at: '2026-03-16T01:00:00.000Z' };
const answeredQuestion = { ...question, answerCount: 1 };
const waitingAnswer = { ...answer, id: 'c'.repeat(32), status: 'waiting' } as const;
const answerPage = { answers: [answer, waitingAnswer], page: 1, hasNext: true };
const answerForm = (text: string) => {
  const result = checkAnswer(text);
  return render.renderAnswerForm(app, { question, text, errors: result.ok ? [] : result.errors });
};
const closed = { ...question, status: 'closed', closedAs: 'answered' } as const;
const questionPage = { questions: [question, waitingQuestion], page: 1, hasNext: true };
const correction = {
  id: 'c'.repeat(32),
  changes: { caption: 'In May', author: 'Ann', license: 'Ann said yes', licenseUrl: null },
  createdAt: '2026-03-17T01:00:00.000Z',
};
const correcting: render.CorrectPhotoView = {
  photo,
  by: 'uploader',
  fields: photoFormOf(photo),
  needsReview: true,
  hasWaiting: true,
};
const photoChange = {
  action: 'hide',
  actorName: 'Dot',
  at: '2026-03-16T01:00:00.000Z',
  reason: 'Not a place',
} as const;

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
  removedAt: null,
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
  { ...change, edit: { removed: true } },
];
const names: AccountAdminView['names'] = [
  { ...change, edit: { displayName: ['Sam', 'Sam B.'] }, previousLevel: null, reason: '' },
];
const account = (extra: Partial<AccountAdminView> = {}) =>
  render.renderAccountAdmin(app, {
    account: sam,
    changes,
    hasOlderChanges: true,
    names,
    hasOlderNames: true,
    isSelf: false,
    ...extra,
  });
const waiting: AddedAccount = {
  id: 'a1',
  email: 'rosa@anytown.example',
  trustLevel: 'new',
  addedBy: { id: 'u-sam', displayName: 'Sam', isAdmin: true },
  createdAt: '2026-03-16T01:00:00.000Z',
  emailStatus: 'failed',
  attempt: 1,
};
const accounts = {
  added: [waiting, { ...waiting, id: 'a2', email: 'ann@anytown.example', emailStatus: 'sent' }],
  staff: [sam],
  others: [sam],
  changes,
  hasOlderChanges: true,
} satisfies Partial<AccountsView>;

const passkey = {
  id: 'p1',
  name: 'Phone',
  relyingPartyId: 'anytown.example',
  createdAt: '2026-03-16T01:00:00.000Z',
  lastUsedAt: null,
};

/** As the server says them. Its tests check that they are tied to their fields. */
const NO_EMAIL = 'Enter a full email address, such as name@example.com.';
const NO_TITLE = 'Type a title for the page.';
const NO_REASON = ['Give a reason so other moderators understand the change.'];
const protection = {
  actorName: 'Dot',
  at: '2026-03-16T01:00:00.000Z',
  needsApproval: true,
  reason: 'The rules for everyone',
};
const NO_CHOICE = 'Choose an option from “Replacement”.';
const logo = {
  src: '/assets/logo-0123abcd.svg',
  dark: '/assets/logo-dark-0123abcd.svg',
  width: 250,
  height: 100,
  replacesName: false,
};

/** Every page. The name starts with the template, so that the first test can find a missing one. */
const PAGES: Record<string, string> = {
  renderHome: render.renderHome(ctx, { recent, pages: summaries }),
  'renderHome, empty': render.renderHome(ctx, { recent: [], pages: [] }),
  renderPage: render.renderPage(ctx, page),
  'renderPage, with a main photo': render.renderPage(ctx, {
    ...page,
    mainPhoto: render.photoInText(photo, null, 'main'),
  }),
  'renderPage, with photos in the text': render.renderPage(ctx, { ...page, bodyHtml: inText }),
  'renderHome, with a logo': render.renderHome(
    { ...ctx, assets: { ...ctx.assets, logo } },
    { recent, pages: summaries },
  ),
  'renderEditor, with a logo': render.renderEditor(
    { ...app, assets: { ...app.assets, logo: { ...logo, replacesName: true } } },
    editor,
  ),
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
    results: summaries.map((found, i) => ({
      page: found,
      snippet: '',
      ...(i ? {} : { photo }),
    })),
    more: true,
    vocabulary: testVocabulary,
  }),
  renderMessage: render.renderMessage(app, { title: 'Sorry', path: '/x', paragraphs: ['No.'] }),
  renderSendAgain: render.renderSendAgain(app, {
    path: '/admin/review/rev-2',
    reason: 'Nothing has changed.',
    sent: [['action', 'approve']],
  }),
  renderReadRefused: render.renderReadRefused(app, { label: 'Anytown', path: '/x', next: '/x' }),
  renderRefusedForm: render.renderRefusedForm(
    { ...app, notice: 'Only from here.' },
    { path: '/x', reason: 'No.', sent: [['note', 'A text']], signInNext: '/account' },
  ),
  renderSignIn: render.renderSignIn(app, { next: '/', errors: [NO_EMAIL] }),
  'renderSignIn, with passkeys': render.renderSignIn(app, {
    next: '/',
    errors: ['This passkey doesn’t work here.'],
    passkeys: true,
  }),
  renderSignInSent: render.renderSignInSent(app, {
    email: 'a@anytown.example',
    next: '/',
    devMailbox: true,
  }),
  renderVerify: render.renderVerify(app, {
    token: 't',
    next: '/',
    email: 'a@anytown.example',
    newAccount: true,
    errors: checkDisplayName(''),
    passkeys: true,
  }),
  renderAccount: render.renderAccount(app, {
    ...ownAccount,
    moderation,
    edits: [ownEdit, { ...ownEdit, id: 'rev-4', status: 'published' }],
    hasMoreEdits: true,
    waitingEdits: 1,
    photos: [photo, waitingPhoto],
    hasMorePhotos: true,
    questions: [question, closed].map((q, i) => ({ ...q, id: `${i}`.repeat(32) })),
    hasMoreQuestions: true,
    answers: [answer],
    hasMoreAnswers: true,
    takesPhotos: true,
  }),
  'renderAccount, new': render.renderAccount(app, ownAccount),
  'renderAccount, with passkeys': render.renderAccount(app, {
    ...ownAccount,
    passkeys: { list: [passkey, { ...passkey, id: 'p2' }], relyingPartyId: 'anytown.example' },
    otherBrowsers: 2,
    errors: checkPasskeyName('x'.repeat(41)),
    newPasskeyName: 'x'.repeat(41),
  }),
  renderOwnEdits: render.renderOwnEdits(app, {
    edits: [ownEdit],
    onlyWaiting: true,
    page: 2,
    hasNext: true,
  }),
  'renderOwnEdits, empty': render.renderOwnEdits(app, {
    edits: [],
    onlyWaiting: false,
    page: 1,
    hasNext: false,
  }),
  renderNameForm: render.renderNameForm(app, {
    displayName: 'Dot',
    changesPerDay: 5,
    typedName: '',
    errors: checkDisplayName(''),
  }),
  renderModeration: render.renderModeration(moderator, moderation),
  'renderModeration, with a reminder': render.renderModeration(moderator, moderation, {
    isOutdated: true,
  }),
  renderUpdatePages: render.renderUpdatePages(moderator, { update: null, waiting: 0 }),
  'renderUpdatePages, while it runs': render.renderUpdatePages(moderator, {
    update: siteUpdate,
    waiting: 0,
  }),
  'renderUpdatePages, with a page that nobody can open': render.renderUpdatePages(moderator, {
    update: { ...siteUpdate, isRunning: false, left: 0, finishedAt: '2026-06-01T12:05:00.000Z' },
    waiting: 1,
    unreachable: ['questions'],
  }),
  'renderAccountAdmin, with the menu': render.renderAccountAdmin(moderator, {
    account: sam,
    changes: [],
    hasOlderChanges: false,
    names: [],
    hasOlderNames: false,
    isSelf: false,
  }),
  renderPasskey: render.renderPasskey(app, {
    passkey,
    relyingPartyId: 'anytown.example',
    typedName: '',
    errors: checkPasskeyName('x'.repeat(41)),
  }),
  renderPasskeyOffer: render.renderPasskeyOffer(app, {
    next: '/',
    errors: ['The passkey was not added.'],
  }),
  renderDevMailbox: render.renderDevMailbox(app, []),
  renderAddPage: render.renderAddPage(app, { title: '', errors: [NO_TITLE] }),
  'renderAddPage, a page that exists': render.renderAddPage(app, {
    title: "Lucky's Diner",
    found: { kind: 'exists', page: diner },
  }),
  'renderAddPage, a page that waits for review': render.renderAddPage(app, {
    title: "Lucky's Diner",
    found: { kind: 'waiting', isOwn: false, slug: 'luckys-diner' },
  }),
  'renderAddPage, an own page that waits for review': render.renderAddPage(app, {
    title: "Lucky's Diner",
    found: { kind: 'waiting', isOwn: true, slug: 'luckys-diner' },
  }),
  'renderAddPage, similar pages': render.renderAddPage(app, {
    title: "Lucky's Diner",
    found: {
      kind: 'similar',
      slug: 'luckys-diner',
      results: summaries.map((found) => ({ page: found, snippet: '' })),
      vocabulary: testVocabulary,
    },
  }),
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
    preview: {
      html: bodyHtml,
      hasText,
      missingLinks: [
        { slug: 'elm' },
        { slug: 'elm-prak', suggestion: { slug: 'elm-park', title: 'Elm Park' } },
      ],
      linkWarnings: [
        { kind: 'own', link: '/admin' },
        { kind: 'own', link: '[[Events]]', instead: '[Events](/events)' },
        { kind: 'section', link: '#history' },
      ],
      missingPhotos: ['/media/x'],
    },
  }),
  'renderEditor, with edits that wait': render.renderEditor(app, {
    ...editor,
    waitingRevisionId: 'rev-w',
    waiting: {
      own: revision,
      others: [revision, revision],
      outdated: [],
      goesLive: true,
      mayReview: true,
    },
    conflict: { hunks, source: revision },
  }),
  'renderEditor, from an own edit that is outdated': render.renderEditor(app, {
    ...editor,
    waitingRevisionId: 'rev-w',
    waiting: { own: null, others: [], outdated: [revision], goesLive: false, mayReview: false },
    conflict: { hunks, source: 'since-sent' },
  }),
  'renderEditor, with choices': render.renderEditor(app, {
    ...editor,
    merge: openMerge,
    choices: { 'a-1': 'mine' },
  }),
  'renderEditor, with the changes of two people': render.renderEditor(app, {
    ...editor,
    errors: ['a page can have at most 30 tags'],
    merge: {
      people: ['Dot', 'Sam'],
      since: 'opened',
      hunks,
      conflicts: [],
      renamed: [{ from: '1', to: '2' }],
      lost: ['3'],
    },
  }),
  'renderEditor, with a main photo': render.renderEditor(app, {
    ...editor,
    takesPhotos: true,
    photos: [{ id: photo.id, found: render.photoInText(photo, null) }],
    fields: { ...editor.fields, pastedMainPhoto: 'the mill' },
    errors: ['main_photo must be /media/ and the id of a photo'],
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
  'renderRevision, hidden': render.renderRevision(app, {
    ...reviewed,
    slug: 'luckys-diner',
    revision: { ...revision, summary: null, hidden: true },
    hunks: null,
    photos: null,
    isCurrent: false,
    currentRevisionId: 'rev-3',
    canRestore: false,
    hiding: 'read',
  }),
  renderHideVersion: render.renderHideVersion(moderator, hiding),
  'renderHideVersion, after a problem': render.renderHideVersion(moderator, {
    ...hiding,
    sent: { action: 'hide', reason: '', errors: checkHiding([], '').errors },
  }),
  'renderHideVersion, hidden': render.renderHideVersion(moderator, {
    ...hiding,
    revision: { ...revision, summary: null, hidden: true },
    linesOnPage: { kind: 'unknown' },
    changes: [{ step: 'hide', actorName: 'Sam', at: revision.createdAt, reason: 'Private' }],
    text: { source: 'Shady.', summary: 'Added shade' },
    showAgain: { state: 'a1' },
    sent: { action: 'show', reason: '', errors: checkReason('', 'moderators').errors },
  }),
  'renderHideVersion, hidden and not read': render.renderHideVersion(moderator, {
    ...hiding,
    revision: { ...revision, summary: null, hidden: true },
    offered: [],
    mayRead: true,
    showAgain: { state: 'a1' },
  }),
  renderVersionShown: render.renderVersionShown(moderator, revision),
  renderVersionsHidden: render.renderVersionsHidden(moderator, {
    slug: 'luckys-diner',
    revisionId: 'rev-2',
    count: 2,
    isPublished: true,
    followsLater: true,
  }),
  renderReviewQueue: render.renderReviewQueue(
    app,
    [
      { ...reviewed, needsApproval: false, stale: null },
      {
        ...reviewed,
        needsApproval: true,
        stale: { kind: 'unknown' },
        replaced: [revision, revision],
      },
      {
        ...reviewed,
        revision: { ...revision, id: 'rev-3' },
        needsApproval: false,
        stale: { kind: 'ready', currentRevisionId: 'rev-1', hash: 'abc' },
      },
      {
        ...reviewed,
        revision: { ...revision, id: 'rev-4' },
        needsApproval: false,
        stale: { kind: 'overlap' },
        isOwn: true,
      },
    ],
    [],
  ),
  'renderReviewQueue, with photos': render.renderReviewQueue(
    moderator,
    [{ ...reviewed, needsApproval: false, stale: null }],
    [waitingPhoto, { ...waitingPhoto, id: photo.id, author: null }],
  ),
  'renderReviewQueue, with photo corrections': render.renderReviewQueue(
    moderator,
    [],
    [],
    [],
    [],
    [
      { photo, correction },
      { photo: { ...photo, id: waitingPhoto.id }, correction },
    ],
  ),
  'renderReviewQueue, with questions': render.renderReviewQueue(
    moderator,
    [{ ...reviewed, needsApproval: false, stale: null, questions: [question] }],
    [],
    [waitingQuestion, { ...waitingQuestion, id: 'e'.repeat(32) }],
  ),
  'renderPage, with questions': render.renderPage(ctx, {
    ...page,
    questions: { questions: [question, waitingQuestion], total: 7 },
  }),
  renderQuestions: render.renderQuestions(ctx, { ...questionPage, filter: { type: 'source' } }),
  'renderQuestions, of one page': render.renderQuestions(ctx, {
    ...questionPage,
    filter: {},
    about: diner,
  }),
  'renderQuestions, empty': render.renderQuestions(ctx, {
    questions: [],
    filter: {},
    page: 2,
    hasNext: false,
  }),
  renderQuestion: render.renderQuestion(ctx, question, NO_REPLIES),
  'renderQuestion, answered': render.renderQuestion(ctx, closed, {
    answers: [],
    edits: [edit, edit],
  }),
  'renderQuestion, with answers': render.renderQuestion(ctx, answeredQuestion, {
    answers: [answer, { ...answer, id: 'd'.repeat(32) }],
    edits: [],
  }),
  'renderQuestions, with answers': render.renderQuestions(ctx, {
    questions: [answeredQuestion],
    filter: { needsEdit: true },
    page: 1,
    hasNext: false,
  }),
  'renderPage, with answers': render.renderPage(ctx, {
    ...page,
    questions: { questions: [question, { ...answeredQuestion, id: 'd'.repeat(32) }], total: 2 },
  }),
  'renderReviewQueue, with answers': render.renderReviewQueue(
    moderator,
    [],
    [],
    [],
    [waitingAnswer, { ...waitingAnswer, id: 'e'.repeat(32) }],
  ),
  'renderEditor, with answers': render.renderEditor(app, {
    ...editor,
    questions: {
      open: [answeredQuestion],
      answers: new Map([[question.id, [answer]]]),
      ticked: [question.id],
    },
  }),
  renderAnswerForm: render.renderAnswerForm(app, { question }),
  'renderAnswerForm, a problem': answerForm(' '),
  renderOwnAnswers: render.renderOwnAnswers(app, answerPage),
  'renderOwnAnswers, empty': render.renderOwnAnswers(app, {
    answers: [],
    page: 1,
    hasNext: false,
  }),
  renderOwnAnswer: render.renderOwnAnswer(app, answer),
  'renderOwnAnswer, a problem': render.renderOwnAnswer(app, answer, ['It changed.']),
  renderModeratedAnswer: render.renderModeratedAnswer(moderator, {
    answer: waitingAnswer,
    actions: answerActions('moderator', 'waiting'),
    changes: [],
  }),
  'renderModeratedAnswer, a problem': render.renderModeratedAnswer(moderator, {
    answer,
    actions: answerActions('moderator', 'published'),
    changes: [{ step: 'approve', actorName: 'Dot', at: answer.createdAt, reason: '' }],
    sent: { action: 'hide', reason: '', errors: NO_REASON },
  }),
  renderUnsavedAnswerDecision: render.renderUnsavedAnswerDecision(app, {
    id: answer.id,
    action: 'hide',
    reason: 'Private',
    version: '1',
    errors: ['You’re signed out.'],
  }),
  renderLostText: render.renderLostText(app, {
    title: 'Your answer isn’t saved',
    path: '/account/answers/new',
    paragraphs: ['Someone closed this question.'],
    text: 'Ann',
  }),
  'renderReviewQueue, with reports': render.renderReviewQueue(
    moderator,
    [{ ...reviewed, needsApproval: false, stale: null }],
    [],
    [],
    [],
    [],
    reportGroups,
  ),
  renderReportForm: render.renderReportForm(app, { subject: reportedPage }),
  'renderReportForm, a problem': render.renderReportForm(
    { ...app, account: null, csrfToken: null },
    { subject: reportedPage, errors: reportErrors },
  ),
  renderReportSent: render.renderReportSent(app, reportedPage),
  renderClosedReports: render.renderClosedReports(moderator, {
    reports: reportGroups.map((group) => ({
      ...group,
      reason: 'wrong',
      action: 'fixed',
      report: group.reports[0]!,
      actorName: 'Dot',
      at: '2026-03-18T01:00:00.000Z',
    })),
    page: 2,
    hasNext: true,
  }),
  'renderClosedReports, empty': render.renderClosedReports(moderator, {
    reports: [],
    page: 1,
    hasNext: false,
  }),
  renderAskQuestion: render.renderAskQuestion(app, { page: diner, sections: [] }),
  'renderAskQuestion, a problem': questionForm({ section: 'Gone' }),
  renderOwnQuestions: render.renderOwnQuestions(app, questionPage),
  'renderOwnQuestions, empty': render.renderOwnQuestions(app, {
    questions: [],
    page: 1,
    hasNext: false,
  }),
  renderOwnQuestion: render.renderOwnQuestion(app, question, NO_REPLIES),
  'renderOwnQuestion, a problem': render.renderOwnQuestion(app, question, NO_REPLIES, [
    'It changed.',
  ]),
  renderModeratedQuestions: render.renderModeratedQuestions(moderator, questionPage),
  renderModeratedQuestion: render.renderModeratedQuestion(moderator, {
    question: waitingQuestion,
    actions: questionActions('moderator', waitingQuestion),
    ...NO_REPLIES,
    changes: [],
  }),
  'renderModeratedQuestion, a problem': render.renderModeratedQuestion(moderator, {
    question,
    actions: questionActions('moderator', question),
    answers: [answer, waitingAnswer],
    edits: [edit],
    changes: [{ step: 'reopen', actorName: 'Dot', at: question.createdAt, reason: '' }],
    sent: { action: 'hide', reason: '', errors: NO_REASON },
  }),
  renderUnsavedQuestionDecision: render.renderUnsavedQuestionDecision(app, {
    id: question.id,
    action: 'hide',
    reason: 'Private',
    version: '1',
    errors: ['You are signed out.'],
  }),
  renderPhotoPage: render.renderPhotoPage(ctx, photo, [photoUser]),
  renderRemovedPhoto: render.renderRemovedPhoto(ctx, photo.id),
  renderPhotoForm: render.renderPhotoForm(app, { isOn: true }),
  'renderPhotoForm, a problem': photoForm({ caption: 'x'.repeat(301) }),
  'renderPhotoForm, off': render.renderPhotoForm(app, { isOn: false }),
  renderOwnPhotos: render.renderOwnPhotos(app, {
    photos: [photo, { ...photo, status: 'hidden' }],
    page: 2,
    hasNext: true,
  }),
  'renderOwnPhotos, empty': render.renderOwnPhotos(app, { photos: [], page: 1, hasNext: false }),
  ...Object.fromEntries(
    PHOTO_STATUSES.map((status) => [
      `renderOwnPhoto, ${status}`,
      render.renderOwnPhoto(app, status === 'deleted' ? deletedPhoto : { ...photo, status }, {
        filesRemain: status === 'deleted',
      }),
    ]),
  ),
  'renderOwnPhoto, with a correction': render.renderOwnPhoto(app, photo, {
    filesRemain: false,
    canCorrect: true,
    correction,
    errors: ['Your session changed.'],
  }),
  'renderOwnPhoto, with a rejection': render.renderOwnPhoto(app, photo, {
    filesRemain: false,
    canCorrect: true,
    rejection: { reason: 'Not her', at: photo.createdAt },
  }),
  renderCorrectPhoto: render.renderCorrectPhoto(app, correcting),
  'renderCorrectPhoto, a problem': render.renderCorrectPhoto(app, {
    ...correcting,
    photo: { ...photo, author: 'Ann', license: 'She said yes', licenseUrl: null },
    by: 'moderator',
    changes: correction.changes,
    errors: ['Enter the maker’s name.'],
  }),
  renderReviewCorrection: render.renderReviewCorrection(moderator, { photo, correction }),
  'renderReviewCorrection, a problem': render.renderReviewCorrection(moderator, {
    photo,
    correction,
    sent: { reason: 'x', errors: ['Your reason must be 500 characters or fewer.'] },
  }),
  renderDeleteOwnPhoto: render.renderDeleteOwnPhoto(app, photo, [photoUser]),
  'renderDeleteOwnPhoto, a problem': render.renderDeleteOwnPhoto(
    app,
    waitingPhoto,
    [],
    ['someone was faster'],
  ),
  renderModeratedPhotos: render.renderModeratedPhotos(moderator, {
    photos: [photo, waitingPhoto, deletedPhoto],
    page: 1,
    hasNext: false,
  }),
  renderModeratedPhoto: render.renderModeratedPhoto(moderator, {
    photo: waitingPhoto,
    actions: ['approve', 'reject', 'delete'],
    changes: [],
    pages: [photoUser],
    filesRemain: false,
  }),
  'renderModeratedPhoto, a problem': render.renderModeratedPhoto(moderator, {
    photo,
    actions: ['hide', 'delete'],
    changes: [photoChange, { ...photoChange, action: 'approve', reason: '' }],
    pages: [photoUser],
    filesRemain: false,
    sent: { action: 'delete', reason: '', errors: NO_REASON },
  }),
  'renderModeratedPhoto, deleted': render.renderModeratedPhoto(moderator, {
    photo: deletedPhoto,
    actions: [],
    changes: [{ ...photoChange, action: 'delete-own' }],
    pages: [photoUser],
    filesRemain: true,
  }),
  renderUnsavedPhotoDecision: render.renderUnsavedPhotoDecision(app, {
    id: photo.id,
    action: 'hide',
    reason: 'Not a place',
    version: '1',
    errors: ['you are signed out'],
  }),
  renderVocabulary: render.renderVocabulary(app, {
    vocabulary: retired,
    uses: new Map(),
    pages: summaries,
    waiting: 2,
  }),
  renderTags: render.renderTags(app, {
    vocabulary: undecided,
    uses: new Map(),
    waiting: 0,
    examples: new Map([['tags/cats', [{ slug: 'elm-park', title: 'Elm Park' }]]]),
    errors: ['cats: already in use'],
  }),
  'renderEntry, new': newEntry({ errors: ['Enter a name.', 'choose a group'] }),
  'renderEntry, a place type': entryPage('types/park', testVocabulary, {
    retireErrors: [NO_CHOICE],
  }),
  'renderEntry, retired': entryPage('areas/old-town', retired),
  'renderEntry, a tag to decide': entryPage('tags/cats', undecided),
  renderDefaults: render.renderDefaults(app, {
    vocabulary: testVocabulary,
    chosen: new Set(),
    errors: ['Choose at least one entry.'],
  }),
  renderAccounts: render.renderAccounts(app, { ...accounts, page: 1, hasNext: true }),
  'renderAccounts, page 2': render.renderAccounts(app, { ...accounts, page: 2, hasNext: false }),
  'renderAccounts, a problem': render.renderAccounts(app, {
    ...accounts,
    page: 1,
    hasNext: false,
    errors: ['Your session changed. Nothing was removed.'],
  }),
  renderAddAccount: render.renderAddAccount(app, {}),
  'renderAddAccount, a problem': render.renderAddAccount(app, {
    errors: [NO_EMAIL, 'Choose a role.'],
  }),
  'renderAddAccount, an account that exists': render.renderAddAccount(app, {
    email: 'sam@anytown.example',
    trustLevel: 'new',
    found: { kind: 'account', id: 'u-sam', displayName: 'Sam', isSuspended: true },
  }),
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
  'renderAccountAdmin, removed': account({ account: { ...sam, removedAt: change.at } }),
  renderRemoveAccount: render.renderRemoveAccount(app, { account: sam, isSelf: true }),
  'renderRemoveAccount, a problem': render.renderRemoveAccount(app, {
    account: { ...sam, status: 'suspended' },
    isSelf: false,
    errors: ['Your session changed.'],
  }),
  'renderAccountAdmin, suspended': account({ account: { ...sam, status: 'suspended' } }),
  'renderAccountAdmin, a problem': account({
    sent: { input: { trustLevel: '' }, reason: '', version: '1', errors: ['Choose a role.'] },
  }),
  renderProtectedPages: render.renderProtectedPages(moderator, [
    { slug: 'elm-park', title: 'Elm Park', change: protection },
    { slug: 'areas/old-town', title: 'Old Town', change: null },
  ]),
  'renderBrokenLinks, with an error': render.renderBrokenLinks(moderator, {
    links: [brokenLink, { ...brokenLink, id: 'b2', address: 'https://gone.example/' }],
    hasMore: true,
    errors: ['Your session changed.'],
  }),
  'renderBrokenLinks, without any': render.renderBrokenLinks(moderator, {
    links: [],
    hasMore: false,
  }),
  'renderProtectedPages, empty': render.renderProtectedPages(moderator, []),
  renderProtection: render.renderProtection(moderator, {
    page: { slug: 'elm-park', title: 'Elm Park', needsApproval: false, version: '' },
    pagePath: '/elm-park',
    changes: [],
    hasOlderChanges: false,
    sent: { needsApproval: 'true', reason: '', version: '', errors: NO_REASON },
  }),
  'renderProtection, a protected page': render.renderProtection(moderator, {
    page: { slug: 'elm-park', title: 'Elm Park', needsApproval: true, version: 'log-1' },
    pagePath: '/elm-park',
    changes: [protection],
    hasOlderChanges: true,
  }),
  renderUnsavedProtection: render.renderUnsavedProtection(app, {
    slug: 'elm-park',
    needsApproval: 'true',
    reason: '',
    version: '',
    errors: NO_REASON,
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

function expectSoundIds(html: string): void {
  const all = tagsIn(html);
  const ids = all.flatMap(({ attributes }) => attributes.id ?? []);
  expect(ids).toEqual([...new Set(ids)]);
  const named = all.flatMap(({ attributes: a }) => [
    ...['for', 'aria-describedby', 'aria-labelledby'].flatMap((key) => a[key]?.split(' ') ?? []),
    ...(a.href?.startsWith('#') ? [a.href.slice(1)] : []),
  ]);
  expect(named.filter((id) => !ids.includes(id))).toEqual([]);
}

describe('the structure of pages', () => {
  it('is checked for every template', () => {
    const covered = Object.keys(PAGES).map((name) => name.split(',')[0]);
    // Parts of a page, and files that are no page.
    const parts = ['renderLayout', 'renderDiff', 'renderMapPlaces', 'renderSitemap'];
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
    expectSoundIds(html);
  });

  it('has no id on a page with a text that a section could take', () => {
    const withText = Object.entries(PAGES).filter(
      ([name, html]) => html.includes(bodyHtml) && !name.startsWith('renderEditor'),
    );
    expect(withText.length).toBeGreaterThan(4);
    for (const [name, html] of withText) {
      const ids = tagsIn(html.replace(bodyHtml, '')).flatMap(
        ({ attributes }) => attributes.id ?? [],
      );
      expect(
        ids.filter((id) => !isReservedSectionId(id)),
        name,
      ).toEqual([]);
    }
    // The preview has a prefix for its sections instead.
    for (const [name, html] of Object.entries(PAGES)) {
      const ids = tagsIn(html.replace(bodyHtml, '')).flatMap(
        ({ attributes }) => attributes.id ?? [],
      );
      expect(
        ids.filter((id) => id.startsWith(SECTION_ID_PREFIX)),
        name,
      ).toEqual([]);
    }
  });

  it.each(Object.entries(PAGES))('%s gives the focus to one element at most', (_, html) => {
    const focused = tagsIn(html).filter(({ attributes }) => 'autofocus' in attributes);
    expect(focused.length).toBeLessThanOrEqual(1);
  });

  // Without both, the text below a picture jumps when the picture arrives.
  it.each(Object.entries(PAGES))('%s gives every picture a width and a height', (_, html) => {
    const images = tagsIn(html).filter(({ name }) => name === 'img');
    expect(images).toHaveLength(html.split('<img').length - 1);
    const size: unknown = expect.stringMatching(/^[1-9]\d*$/);
    for (const { attributes } of images)
      expect(attributes).toMatchObject({ width: size, height: size });
  });

  it('has each kind of picture in one of these pages', () => {
    const all = Object.values(PAGES).join('');
    for (const kind of ['site-logo', 'photo-thumbnail', 'main-photo', 'photo-figure'])
      expect(all).toContain(`class="${kind}`);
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

/** The problems in the list of a page: the text, and the id of the field that it links to. */
function listedProblems(html: string): { id: string; text: string; target?: string }[] {
  return [
    ...html.matchAll(/<li id="(problem-\d+)">(?:<a href="#([^"]+)">)?(.*?)(?:<\/a>)?<\/li>/g),
  ].map(([, id = '', target, text = '']) => ({
    id,
    text: text.replace(/&quot;/g, '"').replace(/&#39;/g, "'"),
    ...(target ? { target } : {}),
  }));
}

/**
 * The ids of the fields that name a problem, with the text of the problem. A problem links to
 * something that can take the focus, and only a problem that no field names has no link.
 */
function problemsByField(html: string): Record<string, string> {
  const problems = listedProblems(html);
  const all = tagsIn(html);
  const tied = all.flatMap(({ attributes: a }) => {
    const ids = (a['aria-describedby'] ?? '').split(' ');
    const mine = problems.filter(({ id }) => ids.includes(id));
    expect(a['aria-invalid']).toBe(mine.length ? 'true' : undefined);
    return mine.length ? [{ id: a.id ?? '', mine }] : [];
  });
  for (const problem of problems) {
    const fields = tied.filter(({ mine }) => mine.includes(problem)).map(({ id }) => id);
    expect(problem.target !== undefined, problem.text).toBe(fields.length > 0);
    if (!problem.target) continue;
    const target = all.find(({ attributes }) => attributes.id === problem.target);
    expect(['input', 'select', 'textarea']).toContain(target?.name);
    expect(target?.attributes).not.toHaveProperty('disabled');
    // A set of buttons has the problem as a whole, and the link leads to one of them.
    if (target?.attributes.type !== 'radio') expect(fields).toContain(problem.target);
  }
  return Object.fromEntries(
    tied.map(({ id, mine }) => [id, mine.map(({ text }) => text).join(' ')]),
  );
}

/** The menus of a field share a problem. */
const menus = (id: string, count: number, problem: string) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      `${id}-${i + 1}`,
      expect.stringMatching(problem) as string,
    ]),
  );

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
        area: 'atlantis',
        addressLocality: long,
        addressPostalCode: long,
        lat: 'north',
        tags: 'no/tag',
        summary: long,
      }),
    ).toEqual({
      'f-title': '“Title” is required.',
      'f-place-type': `“Place type” has "castle", which is not in this site's place types.`,
      'f-area': expect.stringMatching(/^“Neighborhood” has "atlantis", which/),
      'f-address-locality': expect.stringMatching(/^“Locality” must be 100 characters/),
      'f-address-postal-code': expect.stringMatching(/^“Postal code” must be 100 characters/),
      'f-lat': 'Fill in both “Latitude” and “Longitude”, as numbers.',
      'f-lng': 'Fill in both “Latitude” and “Longitude”, as numbers.',
      'f-tags': expect.stringMatching(/^“Tags” can have only lowercase letters/),
      'f-summary': '“Summary” must be 300 characters or fewer.',
    });
    expect(edit({ type: 'castle' })).toEqual({
      'f-type': expect.stringMatching(/^“Kind of page” must be one of: Place, Event, .*Guide\.$/),
    });
    expect(edit({ addressLocality: 'Elsewhere' })).toEqual({
      'f-address-street': expect.stringMatching(/^An address needs “Street address”/),
    });
    const outside = '“Latitude” and “Longitude” are outside this site’s map area.';
    expect(edit({ lat: '1', lng: '1' })).toEqual({ 'f-lat': outside, 'f-lng': outside });
    expect(edit({ type: 'event', eventCategories: ['parade-of-castles'] })).toEqual(
      menus('f-event-category', 3, '^“Event categories” has "parade-of-castles", which is not'),
    );
    expect(edit({ type: 'description', area: 'old-town' })).toEqual({
      'f-area': 'A description page can’t have a value in “Neighborhood”.',
    });
    expect(edit({ tags: Array.from({ length: 31 }, (_, i) => `tag-${i}`).join() })).toEqual({
      'f-tags': expect.stringMatching(/^A page can have at most/),
    });
    expect(edit({ body: 'x'.repeat(2_000_000) })).toEqual({
      'f-body': expect.stringMatching(/^The page is too long/),
    });

    const others = ['a', 'b', 'c', 'd'];
    const type = 'f-other-place-type';
    expect(edit({ otherPlaceTypes: ['park'] })).toEqual(
      menus(type, 3, '^“Also listed as” needs a “Place type”\\.$'),
    );
    expect(edit({ placeType: 'restaurant', otherPlaceTypes: others })).toEqual(
      menus(type, 4, '^A place can have at most'),
    );
    expect(edit({ type: 'event', eventCategories: others })).toEqual(
      menus('f-event-category', 4, '^An event can have at most'),
    );
  });

  it('never links to a field that the chosen kind of page hides', () => {
    const long = 'x'.repeat(301);
    const wrong = {
      ...{ title: '', placeType: 'castle', otherPlaceTypes: ['castle'], addressStreet: long },
      ...{ addressLocality: long, addressPostalCode: long, eventCategories: ['castle'] },
      ...{ area: 'atlantis', lat: 'north', tags: 'no/tag', summary: long },
    };
    for (const type of [...PAGE_TYPES.filter((offered) => offered !== 'description'), 'castle']) {
      const all = { ...fields, ...wrong, type };
      const built = sourceFromForm(all, null, testConfig, testVocabulary);
      if (built.ok) throw new Error('The form has no problem');
      const html = render.renderEditor(app, { ...editor, fields: all, errors: built.errors });
      const hidden = [...html.matchAll(/ data-kinds="([^"]*)">\n<label for="([^"]*)"/g)]
        .filter(([, kinds = '']) => !kinds.split(' ').includes(type))
        .map(([, , id]) => id);
      expect(hidden.length, type).toBeGreaterThan(0);
      const targets = listedProblems(html).map(({ target }) => target);
      expect(targets.length, type).toBeGreaterThan(4);
      expect(
        targets.filter((id) => hidden.includes(id)),
        type,
      ).toEqual([]);
    }
  });

  it('links to the coordinate that is wrong', () => {
    const target = (lat: string, lng: string) => {
      const all = { ...fields, lat, lng };
      const built = sourceFromForm(all, null, testConfig, testVocabulary);
      if (built.ok) throw new Error('The form has no problem');
      return listedProblems(render.renderEditor(app, { ...editor, fields: all, ...built }))[0]
        ?.target;
    };
    expect(target('', '-100')).toBe('f-lat');
    expect(target('100', '-100')).toBe('f-lat');
    expect(target('40', '')).toBe('f-lng');
    expect(target('40', 'west')).toBe('f-lng');
    // Both are numbers, and the point is off the map. Either one can be wrong.
    expect(target('12', '-100')).toBe('f-lat');
    expect(target('40', '100')).toBe('f-lat');
  });

  it('never links to a field that the form leaves out', () => {
    // A message for every field, whatever the form is about.
    const long = 'x'.repeat(301);
    const wrong = [
      { title: '', placeType: 'castle', area: 'atlantis', lat: 'north', tags: 'no/tag' },
      { otherPlaceTypes: ['park'], addressStreet: long, addressLocality: long, summary: long },
      { addressPostalCode: long, addressStreet: 'A' },
      { type: 'event', eventCategories: ['parade-of-castles'] },
      { type: 'castle' },
    ].flatMap((changed) => {
      const all = { ...fields, ...changed };
      const built = sourceFromForm(all, null, testConfig, testVocabulary);
      return built.ok ? [] : built.errors;
    });
    const errors = [...new Set(wrong)];
    expect(errors.length).toBeGreaterThan(9);
    const empty = { ...testVocabulary, areas: [], eventCategories: [] };
    for (const extra of [
      {},
      { vocabulary: empty },
      { slug: 'areas/old-town', entryName: 'Old Town' },
      { slug: 'tags/dogs', entryName: 'dogs' },
    ]) {
      const html = render.renderEditor(app, { ...editor, ...extra, errors });
      expect(listedProblems(html)).toHaveLength(errors.length);
      expectSoundIds(html);
    }

    const add = { ...EMPTY_ENTRY_FORM, plural: long, slug: 'Not a slug', group: 'gone' };
    const form = { ...add, terms: long, schemaType: 'Castle', symbol: 'castle' };
    const result = entryFromForm('place-type', form, testVocabulary, null);
    if (result.ok) throw new Error('The form has no problem');
    for (const kind of ['area', 'group', 'place-type', 'event-category', 'tag'] as const)
      expectSoundIds(newEntry({ kind, form, errors: result.errors }));
    for (const slug of ['areas/old-town', 'types/park', 'tags/dogs'])
      expectSoundIds(entryPage(slug, testVocabulary, { errors: result.errors }));
  });

  it('takes the focus as a list, and so does a conflict', () => {
    const focus = /<(\w+) class="notice notice--\w+" role="alert" tabindex="-1" autofocus>/g;
    const count = (html: string) => [...html.matchAll(focus)].length;
    expect(count(PAGES.renderSignIn!)).toBe(1);
    expect(count(PAGES.renderAddPage!)).toBe(1);
    expect(count(PAGES['renderEntry, new']!)).toBe(1);
    expect(count(PAGES['renderAccountAdmin, a problem']!)).toBe(1);
    expect(count(render.renderEditor(app, { ...editor, conflict: { hunks } }))).toBe(1);
    expect(count(PAGES['renderEditor, with choices']!)).toBe(1);
    expect(count(PAGES['renderEditor, with the changes of two people']!)).toBe(1);
    expect(count(PAGES.renderEditor!)).toBe(0);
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
      'f-type': expect.stringMatching(/^“Kind of page” can be “Description” only on the page that/),
    });
    expect(check('tags/dogs', 'topic', { entryName: 'dogs' })).toEqual({
      'f-type': expect.stringMatching(/so “Kind of page” must be “Description”\.$/),
      'f-title': expect.stringMatching(/^The title of this page is/),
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
      'v-name': 'Enter a name.',
      'v-plural': expect.stringContaining('plural name'),
      'v-group': 'Choose a group.',
      'v-terms': expect.stringContaining('search word'),
    });
    expect(add({ slug: 'Not a slug' })).toEqual({
      'v-slug': expect.stringMatching(/^The web address can have only/),
    });
    expect(add({ group: 'gone' })).toEqual({
      'v-group': 'That group isn’t in use. Choose another one.',
    });
    expect(add({ terms: Array.from({ length: 51 }, (_, i) => `word ${i}`).join() })).toEqual({
      'v-terms': expect.stringMatching(/^A place type can have at most/),
    });
    expect(add({ schemaType: 'Castle', symbol: 'castle' })).toEqual({
      'v-schema-type': 'Choose a type for search engines from the list.',
      'v-symbol': 'Choose a symbol from the list.',
    });

    // A name can hold any words, also the words of a problem.
    for (const name of ['Park', 'search words', 'the group', 'is already in use as a name']) {
      const park = { ...entry('types/park'), name };
      const vocabulary = {
        ...testVocabulary,
        placeTypes: [...testVocabulary.placeTypes.filter((t) => t.slug !== 'park'), park],
      } as Vocabulary;
      expect(add({ name: 'Kiosk', slug: 'park' }, vocabulary), name).toEqual({
        'v-slug': expect.stringMatching(/^The web address "park" already belongs to/),
      });
      expect(add({ name, slug: 'other' }, vocabulary), name).toEqual({
        'v-name': `"${name}" is already in use as a name. Choose another one.`,
      });
    }

    const retire = (retireErrors: string[]) =>
      problemsByField(entryPage('types/park', testVocabulary, { retireErrors }));
    expect(retire([NO_CHOICE])).toEqual({ 'v-replacement': NO_CHOICE });
    const gone = retireProblems(testVocabulary, entry('types/park'), 'gone');
    expect(gone).toHaveLength(1);
    expect(retire(gone)).toEqual({ 'v-replacement': gone[0] });
  });

  it('is tied to the web address for each way that one is taken', () => {
    const vocabulary = withRetired(undecided, entry('areas/old-town'), 'riverside');
    for (const [kind, name] of [
      ['tag', 'cats'],
      ['tag', 'spam'],
      ['area', 'Old Town'],
      ['area', 'Riverside'],
      ['area', '東'],
    ] as const) {
      const form = { ...EMPTY_ENTRY_FORM, name };
      const result = entryFromForm(kind, form, vocabulary, null);
      if (result.ok) throw new Error(`${name} has no problem`);
      const slugProblem = result.errors.filter((error) => /web address|^The tag /.test(error));
      expect(slugProblem, name).toHaveLength(1);
      const fields = problemsByField(newEntry({ kind, form, errors: slugProblem }));
      // The form for a tag has no field for the web address.
      if (kind !== 'tag') expect(fields, name).toEqual({ 'v-slug': slugProblem[0] });
    }
  });

  it('is tied to the name of a passkey', () => {
    for (const name of ['x'.repeat(41), 'a\u200bb']) {
      const errors = checkPasskeyName(name);
      const html = render.renderPasskey(app, {
        passkey,
        relyingPartyId: 'anytown.example',
        typedName: name,
        errors,
      });
      expect(problemsByField(html)).toEqual({ 'f-passkey-name': errors[0] });
    }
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
    const missing = expect.stringMatching(/^Give a reason/) as string;
    const long = expect.stringMatching(/^Your reason must be/) as string;
    expect(send({ trustLevel: '' }, '')).toEqual({
      'a-role': 'Choose a role.',
      'a-role-reason': missing,
    });
    expect(send({ trustLevel: 'trusted' }, 'x'.repeat(501))).toEqual({
      'a-role': expect.stringMatching(/^This account already has that role/),
      'a-role-reason': long,
    });
    expect(send({ trustLevel: 'admin' }, 'Helps', 'suspended')).toEqual({
      'a-role': expect.stringMatching(/^A suspended account can’t get a higher role/),
    });
    expect(send({ status: 'suspended' }, '')).toEqual({ 'a-status-reason': missing });
    expect(send({ status: 'active' }, 'x'.repeat(501), 'suspended')).toEqual({
      'a-status-reason': long,
    });
  });

  it('is tied to its field in the form that adds an account', () => {
    const send = (email: string, trustLevel: string) => {
      const checked = checkNewAccount({ email, trustLevel });
      if (checked.ok) throw new Error('The form has no problem');
      return problemsByField(render.renderAddAccount(app, { errors: checked.errors }));
    };
    expect(send('rosa', '')).toEqual({ 'n-email': NO_EMAIL, 'n-role': 'Choose a role.' });
    expect(send('rosa@anytown.example', 'admin')).toEqual({ 'n-role': 'Choose a role.' });
  });

  it('is tied to the reason in the form for a protected page', () => {
    const send = (reason: string) => {
      const checked = checkProtectionEdit({ needsApproval: false }, 'true', reason);
      if (checked.ok) throw new Error('The form has no problem');
      const sent = { needsApproval: 'true', reason, version: '', errors: checked.errors };
      const html = render.renderProtection(moderator, {
        page: { slug: 'elm-park', title: 'Elm Park', needsApproval: false, version: '' },
        pagePath: '/elm-park',
        changes: [],
        hasOlderChanges: false,
        sent,
      });
      return problemsByField(html);
    };
    expect(send('')).toEqual({ 'p-reason': expect.stringMatching(/^Give a reason/) });
    expect(send('x'.repeat(501))).toEqual({
      'p-reason': expect.stringMatching(/^Your reason must be/),
    });
  });

  it('is tied to its field in the form for a photo', () => {
    const send = (sent: Partial<PhotoFormFields>) => problemsByField(photoForm(sent));
    const long = expect.stringMatching(/ must be \d+ characters or fewer\.$/) as string;
    expect(send({})).toEqual({
      'p-description': 'Describe the photo for people who can’t see it.',
      'p-maker': 'Say who made the photo.',
      'p-photo': 'Choose a photo.',
    });
    const other = send({ description: 'A park', maker: 'other' });
    expect(Object.keys(other)).toEqual(['p-author', 'p-license', 'p-photo']);
    const text = 'x'.repeat(1000);
    const all = {
      description: text,
      caption: text,
      maker: 'other',
      author: text,
      license: text,
      sourceUrl: `https://maps.example/${text}${text}`,
    };
    expect(send(all)).toEqual({
      'p-description': long,
      'p-caption': long,
      'p-author': long,
      'p-license': long,
      'p-source': long,
      'p-photo': 'Choose a photo.',
    });
    for (const sourceUrl of ['maps', 'https://sam@maps.example'])
      expect(send({ ...all, sourceUrl })['p-source']).toMatch(/web address of the original/);
    for (const problem of Object.values(PHOTO_FILE_PROBLEMS)) {
      const html = render.renderPhotoForm(app, { isOn: true, errors: [problem] });
      expect(problemsByField(html)).toEqual({ 'p-photo': problem });
    }
  });

  it('is tied to its field in the form for a question', () => {
    const send = (sent: Partial<QuestionFormFields>) => problemsByField(questionForm(sent));
    const NO_TYPE = 'Choose what your question is about.';
    expect(send({})).toEqual({ 'q-text': 'Write your question.', 'q-types': NO_TYPE });
    expect(send({ type: 'wrong', section: 'Gone', text: 'x'.repeat(501) })).toEqual({
      'q-text': expect.stringMatching(/^Your question is too long\./),
      'q-section': expect.stringMatching(/^The page has no section “Gone” anymore\./),
    });
  });

  it('is tied to its field in the form for a report', () => {
    expect(problemsByField(PAGES['renderReportForm, a problem']!)).toEqual({
      'r-reasons': reportErrors[0],
      'r-text': reportErrors[1],
    });
  });

  it('is tied to its field in the form for an answer', () => {
    expect(problemsByField(answerForm(' '))).toEqual({ 'a-text': 'Write your answer.' });
    expect(problemsByField(answerForm('x'.repeat(2001)))).toEqual({
      'a-text': expect.stringMatching(/^Your answer is too long\./),
    });
  });

  it('is tied to the reason in the form for a decision about an answer', () => {
    expect(problemsByField(PAGES['renderModeratedAnswer, a problem']!)).toEqual({
      'q-reason-hide': NO_REASON[0],
    });
  });

  it('is tied to the reason in the form for a decision about a question', () => {
    expect(problemsByField(PAGES['renderModeratedQuestion, a problem']!)).toEqual({
      'q-reason-hide': NO_REASON[0],
    });
  });

  it('is tied to the reason in the form for a decision about a photo', () => {
    expect(problemsByField(PAGES['renderModeratedPhoto, a problem']!)).toEqual({
      'p-reason-delete': NO_REASON[0],
    });
  });

  it('is tied to its field in the forms about a correction of a photo', () => {
    expect(problemsByField(PAGES['renderCorrectPhoto, a problem']!)).toEqual({
      'p-author': 'Enter the maker’s name.',
    });
    const checked = checkPhotoCorrectionForm(
      { ...photo, author: 'Ann' },
      { ...photoFormOf(photo), maker: 'own' },
      { by: 'moderator', siteLicense: undefined },
    );
    const errors = checked.ok ? [] : checked.errors;
    // The photo is the uploader's own by now, so the form has the choice again.
    const html = render.renderCorrectPhoto(app, { ...correcting, by: 'moderator', errors });
    expect(problemsByField(html)).toEqual({ 'p-maker': errors[0] });
    const { errors: long } = checkOptionalReason('x'.repeat(501));
    const sent = { reason: 'x', errors: long };
    const page = render.renderReviewCorrection(moderator, { photo, correction, sent });
    expect(problemsByField(page)).toEqual({ [`c-reason-${photo.id}`]: long[0] });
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
    const rename = (errors: string[]) =>
      problemsByField(render.renderNameForm(app, { displayName: 'Dot', changesPerDay: 5, errors }));
    for (const name of ['', 'a\u200bb'])
      expect(rename(checkDisplayName(name))).toEqual({ 'f-name': checkDisplayName(name)[0] });
    expect(rename(['you changed your name too often'])).toEqual({});
  });
});
