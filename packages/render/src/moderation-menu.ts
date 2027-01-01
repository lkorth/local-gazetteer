import type { RenderContext } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { ANSWERED_QUESTIONS_PATH, ANSWERS_TO_ADD_TITLE } from './question-section.js';

/**
 * The parts of `/admin` and the menu that leads to them (decision 0022). The menu is no protection:
 * every route checks the role itself.
 */

export const MODERATION_PATH = '/admin';
export const REVIEW_PATH = '/admin/review';
export const VOCABULARY_PATH = '/admin/vocabulary';
/** The list of tags. The page of a tag is below it, like the page of any other entry. */
export const TAGS_PATH = `${VOCABULARY_PATH}/tags`;
export const ACCOUNTS_PATH = '/admin/accounts';
export const accountPath = (id: string) => `${ACCOUNTS_PATH}/${encodeURIComponent(id)}`;
/** The list of protected pages. The form for each page is below it. */
export const PROTECTED_PATH = '/admin/protected';

/** All photos. The page where people decide about one photo is below it. */
export const PHOTOS_PATH = '/admin/photos';
/** All questions. The page where people decide about one question is below it. */
export const ALL_QUESTIONS_PATH = '/admin/questions';
/** The page where people decide about one answer is below this. The page of its question lists it. */
export const ANSWERS_ADMIN_PATH = '/admin/answers';

/** The page where people hide a version of a page is below this. The version itself links to it. */
export const VERSIONS_ADMIN_PATH = '/admin/versions';
export const hideVersionPath = (id: string) => `${VERSIONS_ADMIN_PATH}/${id}`;

/** Closes reports from readers, and lists the closed ones. The open ones are in the review queue. */
export const REPORTS_PATH = '/admin/reports';

/** The links to other sites that no longer work. */
export const BROKEN_LINKS_PATH = '/admin/links';

/** The page with the button that renders every page again. */
export const UPDATE_PATH = '/admin/update-pages';

/** Not "Admin", because most people who come here only review edits. */
export const MODERATION_TITLE = 'Moderation';
export const ACCOUNTS_TITLE = 'Accounts and roles';
export const PROTECTED_TITLE = 'Protected pages';
export const UPDATE_TITLE = 'Update all pages';
export const BROKEN_LINKS_TITLE = 'Broken links';
export const PHOTOS_TITLE = 'Photos';
export const ALL_QUESTIONS_TITLE = 'Questions';
/** The page where people decide about a question. */
export const moderatedQuestionPath = (id: string) => `${ALL_QUESTIONS_PATH}/${id}`;
/** What the title means, for the overview and for the list itself. */
export const PROTECTED_ABOUT =
  'On a protected page, edits by new and trusted accounts need approval from a moderator or an admin.';

/** The heading of the overview of the vocabulary. It uses the site's own word for areas. */
export function vocabularyTitle(ctx: RenderContext): string {
  return `${ctx.config.labels.areas}, place types and event categories`;
}

/** What an account may do under `/admin`, and what waits there. Everyone with access reviews. */
export interface Moderation {
  /** Edits that wait for review and that the account may decide about. Null if nobody could count them. */
  waitingEdits: number | null;
  /**
   * Open reports from readers. Null if nobody could count them, and left out for an account
   * that doesn't read reports.
   */
  openReports?: number | null;
  /** Photos that wait for review. Null if nobody could count them. */
  waitingPhotos: number | null;
  /** Corrections of photos that the account may decide about. Null if nobody could count them. */
  waitingCorrections: number | null;
  /** Questions that wait for review. Null if nobody could count them. */
  waitingQuestions: number | null;
  /** Answers in plain words that wait for review. Null if nobody could count them. */
  waitingAnswers: number | null;
  /** Open questions with an answer that their pages don't have yet. Null if nobody could count them. */
  questionsNeedingEdit: number | null;
  /**
   * Links to other sites that no longer work. Null if nobody could count them, and left out if the
   * site doesn't check links.
   */
  brokenLinks?: number | null;
  /** Tags that wait for a decision. Left out for an account that does not decide about tags. */
  waitingTags?: number | null;
  /** True for an account that may protect pages, and that reviews the edits of protected ones. */
  protectsPages: boolean;
  /** True for an account that may hide photos and show them again. */
  moderatesPhotos: boolean;
  /** True for an account that may hide questions and answers, and show them again. */
  moderatesQuestions: boolean;
  /** True for an account that may hide versions of a page (decision 0031). */
  hidesVersions: boolean;
  /** True for an account that may change the areas, the place types and the event categories. */
  managesVocabulary: boolean;
  /** True for an account that may change roles and suspend accounts. */
  managesAccounts: boolean;
  /** True for an account that may have all pages of the site updated. */
  updatesSite: boolean;
}

export interface ModerationPart {
  path: string;
  title: string;
  /** What someone does there. */
  about: string;
  /** How much waits there. Null for a part where nothing waits, or if nobody could count it. */
  waiting: number | null;
}

/** Everything in the review queue, or null if nobody could count one kind. */
export function waitingForReview(may: Moderation): number | null {
  const counts = [
    may.waitingEdits,
    may.waitingPhotos,
    may.waitingCorrections,
    may.waitingQuestions,
    may.waitingAnswers,
    may.openReports === undefined ? 0 : may.openReports,
  ];
  return counts.reduce((sum, n) => (sum === null || n === null ? null : sum + n), 0);
}

/** The parts that the account may use, in the order of the menu. */
export function moderationParts(ctx: RenderContext, may: Moderation): ModerationPart[] {
  return [
    {
      path: REVIEW_PATH,
      title: 'Review queue',
      about:
        may.openReports === undefined
          ? 'Approve or reject the edits, photos, photo corrections, questions and answers waiting for review.'
          : 'Approve or reject the edits, photos, photo corrections, questions and answers waiting for review, and close reports from readers.',
      waiting: waitingForReview(may),
    },
    {
      // The public list. It has no menu, because it's the same for everyone.
      path: ANSWERED_QUESTIONS_PATH,
      title: ANSWERS_TO_ADD_TITLE,
      about: 'Put people’s answers into the pages, or close a question if its page needs no edit.',
      waiting: may.questionsNeedingEdit,
    },
    ...(may.brokenLinks === undefined
      ? []
      : [
          {
            path: BROKEN_LINKS_PATH,
            title: BROKEN_LINKS_TITLE,
            about: 'Fix or remove links to other sites that no longer work.',
            waiting: may.brokenLinks,
          },
        ]),
    ...(may.moderatesPhotos
      ? [
          {
            path: PHOTOS_PATH,
            title: PHOTOS_TITLE,
            about: 'Hide a photo, or show it again.',
            waiting: null,
          },
        ]
      : []),
    ...(may.moderatesQuestions
      ? [
          {
            path: ALL_QUESTIONS_PATH,
            title: ALL_QUESTIONS_TITLE,
            about: 'Hide a question or an answer, or show it again.',
            waiting: null,
          },
        ]
      : []),
    ...(may.protectsPages
      ? [
          {
            path: PROTECTED_PATH,
            title: PROTECTED_TITLE,
            about: PROTECTED_ABOUT,
            waiting: null,
          },
        ]
      : []),
    ...(may.waitingTags === undefined
      ? []
      : [
          {
            path: TAGS_PATH,
            title: 'Tags',
            about: 'Approve or reject new tags, and rename or replace the ones in use.',
            waiting: may.waitingTags,
          },
        ]),
    ...(may.managesVocabulary
      ? [
          {
            path: VOCABULARY_PATH,
            title: vocabularyTitle(ctx),
            about: 'Change the words that classify pages, and their order.',
            waiting: null,
          },
        ]
      : []),
    ...(may.managesAccounts
      ? [
          {
            path: ACCOUNTS_PATH,
            title: ACCOUNTS_TITLE,
            about: 'Find an account, change its role or suspend it.',
            waiting: null,
          },
        ]
      : []),
    ...(may.updatesSite
      ? [
          {
            path: UPDATE_PATH,
            title: UPDATE_TITLE,
            about: 'Bring every page up to date after a change to the site itself.',
            waiting: null,
          },
        ]
      : []),
  ];
}

/**
 * The menu at the top of every page under `/admin`. With `isBelow`, the page is not the one at `path`
 * but belongs to it.
 */
export function moderationMenu(
  ctx: RenderContext,
  may: Moderation,
  path: string,
  isBelow = false,
): RawHtml {
  const parts = moderationParts(ctx, may);
  const open = partOf(path);
  const link = (to: string, title: string, waiting: number | null = null) =>
    html`<li><a href="${to}"${to === path && !isBelow ? html` aria-current="page"` : to === open ? html` aria-current="true"` : ''}>${title}${waiting ? html` (${waiting.toLocaleString('en-US')}<span class="visually-hidden"> waiting</span>)` : ''}</a></li>`;
  return html`<nav class="section-menu" aria-label="${MODERATION_TITLE}">
<ul>${link(MODERATION_PATH, 'Overview')}${parts.map((p) => link(p.path, p.title, p.waiting))}</ul>
</nav>
`;
}

/** The part that a page belongs to. Tags have addresses below the rest of the vocabulary. */
function partOf(path: string): string | null {
  if (path === `${VOCABULARY_PATH}/new/tag`) return TAGS_PATH;
  if (path.startsWith(`${ANSWERS_ADMIN_PATH}/`)) return ALL_QUESTIONS_PATH;
  if (path === REPORTS_PATH) return REVIEW_PATH;
  const parts = [
    REVIEW_PATH,
    BROKEN_LINKS_PATH,
    PHOTOS_PATH,
    ALL_QUESTIONS_PATH,
    PROTECTED_PATH,
    TAGS_PATH,
    VOCABULARY_PATH,
    ACCOUNTS_PATH,
    UPDATE_PATH,
  ];
  return parts.find((part) => `${path}/`.startsWith(`${part}/`)) ?? null;
}
