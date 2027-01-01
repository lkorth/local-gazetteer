import type {
  GazetteerConfig,
  ReportFormFields,
  ReportSubject,
  ReportTarget,
} from '@local-gazetteer/core';
import {
  RATE_LIMITS,
  REPORT_ACTIONS,
  REPORT_PATH,
  canReadReports,
  checkReport,
  reportLimit,
  reportPath,
  reportTarget,
  reportersOf,
  waitInWords,
} from '@local-gazetteer/core';
import {
  REPORTS_PATH,
  REVIEW_PATH,
  html,
  renderClosedReports,
  renderLostText,
  renderMessage,
  renderReportForm,
  renderReportSent,
  signInPath,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import type { Session } from './accounts.js';
import { field } from './auth-routes.js';
import { clientKey } from './client-key.js';
import { BACK_TO_QUEUE, onePage, pageNumber } from './question-route-helpers.js';
import type { Slot } from './rate-limiter.js';
import { D1RateLimiter } from './rate-limiter.js';
import { D1Reports } from './reports.js';
import type { AppCtx, AppEnv } from './session.js';
import { appContext, csrfMatches, page, redirectToSignIn, requestRegion } from './session.js';

const REPORT_SENT_PATH = `${REPORT_PATH}/sent`;

/** Reports from readers, with or without an account (decision 0041). */
export function registerReportRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  const reporters = reportersOf(config);
  if (reporters !== 'off') {
    app.get(REPORT_PATH, async (c) => {
      const target = reportTarget((kind) => c.req.query(kind));
      if (!target) return c.notFound();
      const session = c.get('session');
      if (!session && reporters === 'accounts') return redirectToSignIn(c, reportPath(target));
      const subject = await subjectFor(c, target);
      return subject ? reportForm(c, config, subject) : c.notFound();
    });

    app.post(REPORT_PATH, (c) => report(c, config));

    // What was reported may be gone by now, and nobody has to sign in to read this.
    app.get(REPORT_SENT_PATH, async (c) => {
      const target = reportTarget((kind) => c.req.query(kind));
      const subject = target && (await subjectFor(c, target));
      return page(c, renderReportSent(await appContext(c, config), subject));
    });
  }

  app.get(REPORTS_PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    if (!canReadReports(session.account.trustLevel)) return notAllowed(c, config);
    const { rows, ...window } = await onePage(pageNumber(c.req.query('page')), (limits) =>
      new D1Reports(c.env.DB).decisions(limits),
    );
    return page(c, renderClosedReports(await appContext(c, config), { reports: rows, ...window }));
  });

  app.post(REPORTS_PATH, (c) => decide(c, config));
}

const subjectFor = (c: AppCtx, target: ReportTarget) =>
  new D1Reports(c.env.DB).subjectFor(target, c.get('session')?.account ?? null);

/** The form. After a problem, `sent` has what was typed. */
async function reportForm(
  c: AppCtx,
  config: GazetteerConfig,
  subject: ReportSubject,
  sent?: { fields: ReportFormFields; errors: string[] },
  status: 200 | 401 | 403 | 422 | 429 | 503 = 200,
) {
  return page(c, renderReportForm(await appContext(c, config), { subject, ...sent }), status);
}

async function report(c: AppCtx, config: GazetteerConfig) {
  const form = await c.req.parseBody();
  const fields = { reason: field(form.reason), text: field(form.text) };
  const target = reportTarget((kind) => form[kind]);
  if (!target) return c.notFound();
  const subject = await subjectFor(c, target);
  if (!subject) return isGone(c, config, fields.text);
  const failed = (status: 401 | 403 | 422 | 429 | 503, ...errors: string[]) =>
    reportForm(c, config, subject, { fields, errors }, status);

  const session = c.get('session');
  if (!session && reportersOf(config) === 'accounts')
    return failed(
      401,
      'You’re signed out. Your report is still here. Sign in from another tab or window, then come back. Press “Send report” to refresh this form, then press it again to send your report.',
    );
  // The form said that the moderators see a name.
  if (!session && field(form.csrf))
    return failed(
      401,
      'You’re signed out now. Your report is still here. Send it again to send it without your name, or sign in from another tab or window first.',
    );
  if (session && !csrfMatches(session, form.csrf))
    return failed(
      403,
      'You signed in or out while you were writing. Check your report, then send it again.',
    );
  if (field(form.website))
    return failed(
      422,
      'Your browser filled in a hidden field that has to stay empty. It’s empty again now. Check your report, then send it again.',
    );
  const checked = checkReport(fields);
  if (!checked.ok) return failed(422, ...checked.errors);

  const now = new Date();
  const limiter = new D1RateLimiter(c.env.DB);
  const limit = session
    ? await accountLimit(limiter, session, now)
    : await limitWithoutAccount(c, limiter, config, now);
  if (!limit.allowed) {
    if (limit.retryAfter) c.header('retry-after', String(limit.retryAfter));
    return failed(limit.retryAfter ? 429 : 503, limit.error);
  }
  // An error can come after the report was stored, so then the slots stay taken.
  const result = await new D1Reports(c.env.DB).add(
    { ...target, ...checked, reporterId: session?.account.id ?? null },
    { id: crypto.randomUUID(), now },
  );
  if (result !== 'stored') for (const slot of limit.slots) await limiter.release(slot);
  if (result === 'refused') return failed(403, 'Your account can’t send reports right now.');
  return c.redirect(reportPath(target).replace(REPORT_PATH, REPORT_SENT_PATH), 303);
}

type TakenSlot = Extract<Slot, { allowed: true }>;

/** The slots that a report took, or why it can't be taken now. */
type Limit =
  | { allowed: true; slots: TakenSlot[] }
  /** `retryAfter` is missing if nobody knows when it can. */
  | { allowed: false; error: string; retryAfter?: number };

/** If the limiter fails, the report goes on, as an edit does: its sender has an account that can be suspended. */
async function accountLimit(
  limiter: D1RateLimiter,
  { account }: Session,
  now: Date,
): Promise<Limit> {
  const rule = reportLimit(account.trustLevel);
  try {
    const slot = await limiter.take(`report:${account.id}`, rule, now);
    return slot.allowed
      ? { allowed: true, slots: [slot] }
      : {
          allowed: false,
          error: `You’ve reached your limit of ${rule.requests} reports a day. Try again in ${waitInWords(slot.retryAfter)}.`,
          retryAfter: slot.retryAfter,
        };
  } catch (error) {
    console.error('the report rate limit failed, so the report goes on', error);
    return { allowed: true, slots: [] };
  }
}

/**
 * The limit of the client comes first, so that one client can't use up the limit that everyone without an
 * account shares. If the limiter fails, the report is refused, because nothing else would stop a flood.
 */
async function limitWithoutAccount(
  c: AppCtx,
  limiter: D1RateLimiter,
  config: GazetteerConfig,
  now: Date,
): Promise<Limit> {
  const { contactEmail } = config.site;
  const signIn = 'sign in from another tab or window to send it';
  const tryAgain = (when: string) =>
    contactEmail
      ? `Try again in ${when}, ${signIn}, or write to ${contactEmail}.`
      : `Try again in ${when}, or ${signIn}.`;
  const full = (words: string, retryAfter: number): Limit => ({
    allowed: false,
    error: `${words} ${tryAgain(waitInWords(retryAfter))}`,
    retryAfter,
  });
  try {
    const client = await clientKey(c, 'report-client', now);
    const mine = await limiter.take(client, RATE_LIMITS.reportPerClient, now);
    if (!mine.allowed)
      return full(
        'Your network has reached the daily limit for reports without an account.',
        mine.retryAfter,
      );
    const all = await limiter.take('report-without-account', RATE_LIMITS.reportWithoutAccount, now);
    return all.allowed
      ? { allowed: true, slots: [mine, all] }
      : full('This site can’t take more reports without an account today.', all.retryAfter);
  } catch (error) {
    console.error('the report rate limit failed, so a report without an account is refused', error);
    return {
      allowed: false,
      error: `The site can’t take reports without an account right now. ${tryAgain('a few minutes')}`,
    };
  }
}

/** Someone took it off the site while the form was open. */
async function isGone(c: AppCtx, config: GazetteerConfig, text: string) {
  return page(
    c,
    renderLostText(await appContext(c, config), {
      title: 'Your report wasn’t sent',
      path: REPORT_PATH,
      paragraphs: ['What you reported isn’t on this site anymore.'],
      text,
    }),
    404,
  );
}

// For moderators and admins

async function decide(c: AppCtx, config: GazetteerConfig) {
  const session = c.get('session');
  if (!session) return c.redirect(signInPath(REVIEW_PATH), 303);
  const form = await c.req.parseBody();
  if (!canReadReports(session.account.trustLevel)) return notAllowed(c, config);
  // A form from before a new sign-in. The queue has the reports again, with a form that works.
  if (!csrfMatches(session, form.csrf)) return c.redirect(REVIEW_PATH, 303);
  const action = REPORT_ACTIONS.find((one) => one === form.action);
  if (!action) return c.notFound();
  const result = await new D1Reports(c.env.DB).decide(field(form.report), action, {
    actorId: session.account.id,
    region: requestRegion(c),
    now: new Date(),
  });
  if (result === 'refused') return notAllowed(c, config, { withMenu: false });
  if (result === 'done') return c.redirect(REVIEW_PATH, 303);
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title: 'Your decision didn’t change anything',
      path: REPORTS_PATH,
      paragraphs: [
        html`Someone else closed or reopened this report first, or its text is deleted by now. <a href="${REPORTS_PATH}">Closed reports</a> shows what happened.`,
        html`<a href="${REVIEW_PATH}">${BACK_TO_QUEUE}</a>`,
      ],
    }),
    409,
  );
}

async function notAllowed(c: AppCtx, config: GazetteerConfig, options?: { withMenu: boolean }) {
  return page(
    c,
    renderMessage(await appContext(c, config, options), {
      title: 'Your account can’t do this',
      path: c.req.path,
      paragraphs: ['Only moderators and admins read reports and close them.'],
    }),
    403,
  );
}
