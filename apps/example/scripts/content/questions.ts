import type { AnswerAction, QuestionAction, QuestionDetails } from '@local-gazetteer/core';

/** An answer in plain words. The seed adds it before `then` of its question. */
export interface SeedAnswer {
  authorId: string;
  text: string;
  /** After the question. */
  daysAgo: number;
  /** What a moderator did about it. */
  then?: { action: AnswerAction; reason: string };
  /** True if its author took it back. */
  isWithdrawn?: boolean;
}

/** Questions for the demo: every type, and every state that a question can have. */
export interface SeedQuestion extends QuestionDetails {
  pageSlug: string;
  authorId: string;
  /** Long enough ago to come before the edits in `plan.ts` that answer it. */
  daysAgo: number;
  /** What a moderator did about it a little later. */
  then?: { action: QuestionAction; reason?: string };
  /** True if its author took it back. */
  isWithdrawn?: boolean;
  answers?: readonly SeedAnswer[];
}

/** Answered by a published edit. */
export const SEATS_QUESTION = 'Where did the seats go when the theater closed?';
/** Answered by an edit that waits for review. */
export const LIBRARY_QUESTION = 'Does anyone have a photo of the building for this page?';

export const SEED_QUESTIONS: readonly SeedQuestion[] = [
  {
    pageSlug: 'pratts-grist-mill',
    authorId: 'u-liars',
    text: 'What happened to the turbine after the mill closed?',
    type: 'missing',
    section: null,
    daysAgo: 12,
  },
  {
    pageSlug: 'pratts-grist-mill',
    authorId: 'u-alum88',
    text: 'Which papers say that the society paid one dollar for the mill?',
    type: 'source',
    section: 'Timeline',
    daysAgo: 9,
  },
  {
    pageSlug: 'pratts-grist-mill',
    authorId: 'u-ron',
    text: 'Was the mud really 6 feet deep? The mark on the wall is a lot lower than that.',
    type: 'wrong',
    section: 'Timeline',
    daysAgo: 5,
    answers: [
      {
        authorId: 'u-millrat',
        text: 'It was 6 feet at the wheel pit and about 2 feet on the ground floor.\nThe mark on the wall is from the ground floor.\n\nThe society has a photo of both, in the blue binder.',
        daysAgo: 4,
      },
    ],
  },
  {
    pageSlug: 'pratts-grist-mill',
    authorId: 'u-dot',
    text: 'Do you have photos of the mill from before the restoration, or did someone in your family work there?',
    type: 'memories',
    section: null,
    daysAgo: 2,
  },
  {
    pageSlug: 'areas/old-town',
    authorId: 'u-millrat',
    text: 'Which house in Old Town is the oldest one that still stands?',
    type: 'missing',
    section: null,
    daysAgo: 4,
    answers: [
      { authorId: 'u-newbie', text: 'i think its the brick one next to the bakery', daysAgo: 1 },
    ],
  },
  {
    pageSlug: 'the-bijou',
    authorId: 'u-ferris',
    text: 'What was the first movie you saw at the Bijou?',
    type: 'memories',
    section: null,
    daysAgo: 3,
    answers: [
      {
        authorId: 'u-dot',
        text: 'A cartoon about a duck, some time in the fifties. The sound broke halfway through, so the owner did all the voices from the back row.',
        daysAgo: 2,
      },
      {
        authorId: 'u-ron',
        text: 'I only remember the popcorn. It cost a dime.',
        daysAgo: 2,
      },
      {
        authorId: 'u-liars',
        text: 'Ask the man in the blue house on the corner, he is home every evening.',
        daysAgo: 2,
        then: { action: 'hide', reason: 'It says when a private person is home' },
      },
      { authorId: 'u-alum88', text: 'Wrong theater, sorry.', daysAgo: 2, isWithdrawn: true },
    ],
  },
  {
    pageSlug: 'the-bijou',
    authorId: 'u-alum88',
    text: SEATS_QUESTION,
    type: 'missing',
    section: 'The last show',
    daysAgo: 6,
  },
  {
    pageSlug: 'anytown-public-library',
    authorId: 'u-dot',
    text: LIBRARY_QUESTION,
    type: 'memories',
    section: null,
    daysAgo: 7,
  },
  {
    pageSlug: 'pratts-grist-mill',
    authorId: 'u-ferris',
    text: 'Where is the old turbine now?',
    type: 'missing',
    section: null,
    daysAgo: 8,
    then: { action: 'close-duplicate' },
  },
  {
    pageSlug: 'the-elephant-of-1926',
    authorId: 'u-liars',
    text: 'What was the name of the keeper?',
    type: 'missing',
    section: 'Getting her back',
    daysAgo: 30,
    then: { action: 'close-unanswerable' },
  },
  {
    pageSlug: 'mill-race-trail',
    authorId: 'u-dot',
    text: 'Does the trail have a different name on old maps?',
    type: 'missing',
    section: null,
    daysAgo: 16,
    answers: [
      {
        authorId: 'u-ferris',
        text: 'No, it has the same name on every map that I own.',
        daysAgo: 15,
      },
    ],
    then: { action: 'close-answered' },
  },
  {
    pageSlug: 'founders-park',
    authorId: 'u-ron',
    text: 'Who lives in the white house across from the park now?',
    type: 'missing',
    section: null,
    daysAgo: 10,
    then: { action: 'hide', reason: 'It asks where private people live' },
  },
  {
    pageSlug: 'senior-rock',
    authorId: 'u-newbie',
    text: 'who cares about a rock',
    type: 'wrong',
    section: null,
    daysAgo: 11,
    then: { action: 'reject' },
  },
  {
    pageSlug: 'mill-race-trail',
    authorId: 'u-millrat',
    text: 'Is the trail open in winter?',
    type: 'missing',
    section: null,
    daysAgo: 14,
    isWithdrawn: true,
  },
  {
    pageSlug: 'senior-rock',
    authorId: 'u-newbie',
    text: 'What color was the first coat of paint?',
    type: 'missing',
    section: null,
    daysAgo: 1,
  },
];
