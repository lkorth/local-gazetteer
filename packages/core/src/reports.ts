import { tidyText } from './answers.js';
import type { GazetteerConfig } from './config.js';
import type { TrustLevel } from './page.js';
import { isPhotoId } from './photos.js';
import { isQuestionId } from './questions.js';
import { isValidStorageSlug } from './slug.js';

/** How readers tell the moderators about a problem (decision 0041). */

/** Who can send a report. */
export const REPORTERS = ['everyone', 'accounts', 'off'] as const;
export type Reporters = (typeof REPORTERS)[number];

/** Who can send a report on this site. */
export const reportersOf = ({ moderation }: Pick<GazetteerConfig, 'moderation'>): Reporters =>
  moderation.reports ?? 'everyone';

/** What a report is about. A `version` is one in the history of a page, by its id. */
export const REPORT_KINDS = ['page', 'photo', 'question', 'version'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

/** What a report is about: the slug of a page, or the id of anything else. */
export interface ReportTarget {
  kind: ReportKind;
  target: string;
}

export const REPORT_PATH = '/report';

/** The form for a report about this. */
export const reportPath = ({ kind, target }: ReportTarget) =>
  `${REPORT_PATH}?${kind}=${encodeURIComponent(target)}`;

const IS_TARGET: Record<ReportKind, (value: string) => boolean> = {
  page: isValidStorageSlug,
  photo: isPhotoId,
  question: isQuestionId,
  // Versions have no form of their own that every site shares, so only the length counts.
  version: (value) => value !== '' && value.length <= 100,
};

/** Reads the target from the address of the form, or from its hidden field. Null without a valid one. */
export function reportTarget(field: (kind: ReportKind) => unknown): ReportTarget | null {
  for (const kind of REPORT_KINDS) {
    const target = field(kind);
    if (typeof target === 'string' && target)
      return IS_TARGET[kind](target) ? { kind, target } : null;
  }
  return null;
}

/**
 * - `wrong`: something is wrong or out of date.
 * - `private`: it has private details about someone.
 * - `harmful`: it insults or threatens someone, or it's against the law.
 * - `spam`: spam or advertising.
 * - `copyright`: someone else's work without permission.
 */
export const REPORT_REASONS = [
  'wrong',
  'private',
  'harmful',
  'spam',
  'copyright',
  'other',
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export const MAX_REPORT_LENGTH = 1000;

/** The fields of the form, as they were typed. */
export interface ReportFormFields {
  reason: string;
  text: string;
}

export const EMPTY_REPORT_FORM: ReportFormFields = { reason: '', text: '' };

/**
 * Checks the form. The templates find the field of a problem by its words, see `report-pages.ts` in
 * render.
 */
export function checkReport(
  form: ReportFormFields,
): { ok: true; reason: ReportReason; text: string } | { ok: false; errors: string[] } {
  const reason = REPORT_REASONS.find((one) => one === form.reason);
  const text = tidyText(form.text);
  const errors = [
    ...(reason ? [] : ['Choose what the problem is.']),
    ...(text ? [] : ['Say what’s wrong and where it is.']),
    ...(text.length > MAX_REPORT_LENGTH
      ? [`Your report is too long. It has ${text.length} characters, and ${MAX_REPORT_LENGTH} fit.`]
      : []),
  ];
  return reason && !errors.length ? { ok: true, reason, text } : { ok: false, errors };
}

/** A report, as moderators read it. */
export interface Report {
  id: string;
  reason: ReportReason;
  /** Plain text, never Markdown. */
  text: string;
  /** Null for someone without an account. */
  reporter: { id: string; name: string } | null;
  createdAt: string;
}

/** What moderators need to find the thing that a report is about. */
export interface ReportSubject extends ReportTarget {
  /**
   * The title of the page, the description of the photo or the words of the question. Null for a photo
   * that someone deleted and for a page that never went live.
   */
  title: string | null;
  /** The page that it belongs to. Null for a photo. */
  pageSlug: string | null;
  /** When the version was sent. Null for anything else. */
  versionAt: string | null;
  /** True for a question with answers that readers can see. The queue leaves it out. */
  hasAnswers?: boolean;
}

/** All open reports about one thing. */
export interface ReportGroup extends ReportSubject {
  /** At least one, oldest first. */
  reports: readonly Report[];
}

/**
 * What a moderator does with a report. They close it because they fixed something (`fixed`) or because
 * there was nothing to fix (`dismissed`), or they open a closed one again.
 */
export const REPORT_ACTIONS = ['fixed', 'dismissed', 'reopen'] as const;
export type ReportAction = (typeof REPORT_ACTIONS)[number];

/** How long the text of a closed report stays at least. It goes when someone closes a report after that. */
export const CLOSED_REPORT_DAYS = 30;

/** A decision about a report, from the audit log. */
export interface ReportDecision extends ReportSubject {
  reason: ReportReason;
  action: ReportAction;
  actorName: string;
  at: string;
  /** What someone wrote, if this decision closed the report and the text is still there. */
  report: Report | null;
}

/**
 * Only moderators and admins read reports. An account becomes trusted on its own, and in a small place
 * it could then read what a neighbor said about it.
 */
export function canReadReports(trustLevel: TrustLevel): boolean {
  return trustLevel === 'moderator' || trustLevel === 'admin';
}
