import type {
  BrokenLink,
  AnswerToQuestion,
  PageRecord,
  PageSummary,
  Photo,
  ReportGroup,
  Question,
  RecentChange,
} from '@local-gazetteer/core';
import { testConfig, testVocabulary } from '@local-gazetteer/core/testing';
import type {
  AccountView,
  Moderation,
  OwnEdit,
  SiteUpdate,
  VocabularyContext,
} from '../src/index.js';

export const ctx: VocabularyContext = {
  config: testConfig,
  vocabulary: testVocabulary,
  assets: {
    stylesheets: ['/assets/theme-0123abcd.css'],
    readerScript: '/assets/reader-0123abcd.js',
    icons: {
      svg: '/assets/icon-0123abcd.svg',
      appleTouch: '/assets/apple-touch-icon-0123abcd.png',
    },
    themeColor: { light: '#ffffff', dark: '#1a221e' },
  },
};

export const diner: PageRecord = {
  slug: 'luckys-diner',
  title: "Lucky's Diner",
  type: 'place',
  placeType: 'restaurant',
  area: 'old-town',
  location: { lat: 40.01, lng: -100.02 },
  tags: ['breakfast', 'cash-only'],
  summary: 'Pancakes & coffee since 1952.',
  currentRevisionId: 'rev-1',
  createdAt: '2026-01-01T12:00:00.000Z',
  updatedAt: '2026-03-15T18:30:00.000Z',
};

export const summaries: PageSummary[] = [
  diner,
  {
    slug: 'elm-park',
    title: 'Elm Park',
    type: 'place',
    placeType: 'park',
    area: 'riverside',
    tags: [],
    updatedAt: '2026-02-01T00:00:00.000Z',
  },
  {
    slug: 'areas/old-town',
    title: 'Old Town',
    type: 'description',
    tags: [],
    summary: 'The streets around the square, laid out first.',
    updatedAt: '2026-02-01T00:00:00.000Z',
  },
  {
    slug: 'annual-fair',
    title: 'Annual Fair',
    type: 'event-series',
    tags: ['fair'],
    updatedAt: '2026-02-01T00:00:00.000Z',
  },
];

export const recent: RecentChange[] = [
  {
    revisionId: 'rev-2',
    slug: 'elm-park',
    title: 'Elm Park',
    summary: 'Added <hours>',
    authorName: 'Sam',
    createdAt: '2026-03-16T01:00:00.000Z',
  },
  {
    revisionId: 'rev-1',
    slug: 'luckys-diner',
    title: "Lucky's Diner",
    summary: '',
    authorName: 'Alex',
    createdAt: '2026-03-15T18:30:00.000Z',
  },
];

/** The description page of the Old Town area. */
export const oldTown: PageRecord = {
  slug: 'areas/old-town',
  title: 'Old Town',
  type: 'description',
  tags: ['history'],
  summary: 'The streets around the square, laid out first.',
  currentRevisionId: 'rev-3',
  createdAt: '2026-01-01T12:00:00.000Z',
  updatedAt: '2026-03-01T12:00:00.000Z',
};

/** What a new account with no edits sees on its page. */
export const ownAccount: AccountView = {
  displayName: 'Dot',
  email: 'dot@anytown.example',
  role: 'new',
  editsStillNeeded: 3,
  moderation: null,
  edits: [],
  hasMoreEdits: false,
  waitingEdits: 0,
  photos: [],
  hasMorePhotos: false,
  questions: [],
  hasMoreQuestions: false,
  answers: [],
  hasMoreAnswers: false,
  takesPhotos: false,
};

export const ownEdit: OwnEdit = {
  id: 'rev-3',
  slug: 'mill',
  title: 'Mill',
  summary: 'Added the <hours>',
  status: 'pending',
  createdAt: '2026-03-16T01:00:00.000Z',
};

export const photo: Photo = {
  id: '0123456789abcdef'.repeat(2),
  uploaderId: 'u-dot',
  uploaderName: 'Dot',
  description: 'A <red> brick library',
  caption: 'In the spring of 2025',
  author: null,
  license: 'CC BY-SA 4.0',
  licenseUrl: 'https://license.example/by-sa',
  sourceUrl: null,
  width: 1200,
  height: 900,
  widths: [320, 800, 1600],
  status: 'published',
  version: 1,
  createdAt: '2026-03-16T01:00:00.000Z',
  publishedAt: '2026-03-16T01:00:00.000Z',
  deletedBy: null,
};

/** A photo that its uploader deleted. Only the record is left. */
export const deletedPhoto: Photo = {
  ...photo,
  description: '',
  caption: '',
  license: null,
  licenseUrl: null,
  status: 'deleted',
  deletedBy: 'uploader',
};

/** A photo by someone else that waits for review. */
export const waitingPhoto: Photo = {
  ...photo,
  id: 'fedcba9876543210'.repeat(2),
  caption: '',
  author: 'Sam',
  license: 'Sam said yes',
  licenseUrl: null,
  sourceUrl: 'https://maps.example/sheets/4?a=1&b=2',
  status: 'waiting',
  publishedAt: null,
};

/** An open question, with characters that HTML and Markdown give a meaning. */
export const question: Question = {
  id: '00112233445566778899aabbccddeeff',
  pageSlug: 'luckys-diner',
  pageTitle: "Lucky's Diner",
  authorId: 'u-dot',
  authorName: 'Dot',
  text: 'Is the <b>clock</b> *really* four minutes & "fast"?',
  type: 'source',
  section: 'The <corner> booth',
  status: 'open',
  closedAs: null,
  version: 2,
  createdAt: '2026-03-16T01:00:00.000Z',
  publishedAt: '2026-03-16T01:00:00.000Z',
  closedAt: null,
  answerCount: 0,
};

/** An answer in plain words to `question`. */
export const answer: AnswerToQuestion = {
  id: 'ffeeddccbbaa99887766554433221100',
  questionId: question.id,
  authorId: 'u-sam',
  authorName: 'Sam',
  text: 'It is <b>slow</b> & *old*.\nAsk Ann.\n\nShe knows.',
  status: 'published',
  version: 1,
  createdAt: '2026-03-17T01:00:00.000Z',
  question,
};

/** What an admin may do, with something that waits in each list. */
export const siteUpdate: SiteUpdate = {
  run: 'audit-1',
  isRunning: true,
  total: 1200,
  left: 900,
  startedAt: '2026-06-01T12:00:00.000Z',
  startedBy: 'Dot',
  finishedAt: null,
  isOutdated: false,
};

export const moderation: Moderation = {
  waitingEdits: 2,
  openReports: 0,
  waitingPhotos: 0,
  waitingCorrections: 0,
  waitingQuestions: 0,
  waitingAnswers: 0,
  questionsNeedingEdit: 0,
  brokenLinks: 0,
  waitingTags: 1,
  protectsPages: true,
  moderatesPhotos: true,
  moderatesQuestions: true,
  hidesVersions: true,
  managesVocabulary: true,
  managesAccounts: true,
  updatesSite: true,
};

export const brokenLink: BrokenLink = {
  id: 'b1',
  address: 'https://history.example/mill?page=2&x="1"',
  problem: 'not-found',
  failingSince: '2026-05-20T12:00:00.000Z',
  checkedAt: '2026-06-01T12:00:00.000Z',
  pages: [{ slug: 'elm-park', title: 'Elm <Park>' }],
  pageCount: 1,
};

/** Two reports about a page, one about a photo and one about a version. */
export const reportGroups: readonly ReportGroup[] = [
  {
    kind: 'page',
    target: 'luckys-diner',
    title: 'Lucky’s Diner',
    pageSlug: 'luckys-diner',
    versionAt: null,
    reports: [
      {
        id: 'r-1',
        reason: 'wrong',
        text: 'It’s <closed>.\n\nhttps://diner.example',
        reporter: null,
        createdAt: '2026-03-16T01:00:00.000Z',
      },
      {
        id: 'r-2',
        reason: 'spam',
        text: 'An ad.',
        reporter: { id: 'u-1', name: 'Sam' },
        createdAt: '2026-03-17T01:00:00.000Z',
      },
    ],
  },
  {
    kind: 'photo',
    target: 'a1'.repeat(16),
    title: null,
    pageSlug: null,
    versionAt: null,
    reports: [
      {
        id: 'r-3',
        reason: 'copyright',
        text: 'Mine.',
        reporter: null,
        createdAt: '2026-03-16T01:00:00.000Z',
      },
    ],
  },
  {
    kind: 'version',
    target: 'rev-1',
    title: null,
    pageSlug: 'elm-park',
    versionAt: '2026-03-15T01:00:00.000Z',
    reports: [
      {
        id: 'r-4',
        reason: 'private',
        text: 'A phone number.',
        reporter: null,
        createdAt: '2026-03-16T01:00:00.000Z',
      },
    ],
  },
];
