import type {
  GazetteerConfig,
  QueuedTarget,
  RevisionSummary,
  VersionChange,
} from '@local-gazetteer/core';
import {
  addedLinesStillIn,
  canHideVersions,
  canReadHiddenVersions,
  canShowVersions,
  checkHiding,
  checkReason,
  routesFor,
} from '@local-gazetteer/core';
import type { LinesOnPage, SentHiding } from '@local-gazetteer/render';
import {
  VERSIONS_ADMIN_PATH,
  hideVersionPath,
  html,
  renderHideVersion,
  renderLostText,
  renderVersionShown,
  renderVersionsHidden,
  signInPath,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import type { Session } from './accounts.js';
import { field } from './auth-routes.js';
import { D1PageRepository } from './d1-repository.js';
import type { HiddenText, PageVersions, VersionActor, VersionInRange } from './hidden-versions.js';
import { D1HiddenVersions } from './hidden-versions.js';
import { titleInSource } from './own-edits.js';
import { renderHeld } from './publish.js';
import { publishDeps } from './question-route-helpers.js';
import { FIRST_RETRY_MS } from './render-queue.js';
import { loadPublished } from './revision-text.js';
import type { AppCtx, AppEnv } from './session.js';
import { appContext, csrfMatches, page, redirectToSignIn, requestRegion } from './session.js';

const PATH = `${VERSIONS_ADMIN_PATH}/:id`;

/** What a form of this page holds. */
interface SentForm {
  csrf: unknown;
  action: 'hide' | 'show' | 'read';
  reason: string;
  /** The state of the page, or the last change of the version, that the form started from. */
  state: string;
  /** The versions that the form offered, and the checked ones. */
  listed: ReadonlySet<string>;
  ticked: ReadonlySet<string>;
}

/** A version with all versions of its page. */
interface Found {
  revision: RevisionSummary;
  page: PageVersions;
  isCurrent: boolean;
  /** The versions that can have the same text, with the ones that are hidden already. */
  range: VersionInRange[];
  /** What people did with this version, and the last change. */
  changes: VersionChange[];
  lastChange: string | null;
}

/** What a form was sent to, and who sent it. */
interface FormRequest {
  c: AppCtx;
  config: GazetteerConfig;
  session: Session;
  found: Found;
  sent: SentForm;
}
type Problem = { errors: readonly string[]; status: 403 | 409 | 422 };

/** The page where moderators hide old versions, and admins show them again (decision 0031). */
export function registerHiddenVersionRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  app.get(PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    if (!canHideVersions(session.account.trustLevel)) return notAllowed(c, config, null);
    const found = await findVersion(c, c.req.param('id'));
    return found ? versionPage(c, config, session, found) : c.notFound();
  });

  app.post(PATH, async (c) => {
    const id = c.req.param('id');
    const session = c.get('session');
    const sent = sentForm(await c.req.parseBody({ all: true }));
    if (!session)
      return reasonBack(c, config, sent, 401, 'You’re signed out', [
        'Nothing has changed.',
        html`<a href="${signInPath(hideVersionPath(id))}">Sign in</a>, and then send the form again.`,
      ]);
    const may = { hide: canHideVersions, show: canShowVersions, read: canReadHiddenVersions };
    if (!may[sent.action](session.account.trustLevel)) return notAllowed(c, config, sent);
    const found = await findVersion(c, id);
    if (!found) return c.notFound();
    return { hide, show: showAgain, read }[sent.action]({ c, config, session, found, sent });
  });
}

/**
 * For a form that isn't out of date: the problem that stops it, or null. The answer shows the page as
 * the form knew it. So if something changes now, the next try is a conflict that says so.
 */
function problemWith(request: FormRequest, errors: readonly string[]): Promise<Response> | null {
  const { session, sent } = request;
  if (!csrfMatches(session, sent.csrf))
    return answer(request, {
      errors: [
        'Your session changed while this page was open. Check the form, then send it again.',
      ],
      status: 403,
    });
  return errors.length ? answer(request, { errors, status: 422 }) : null;
}

const answer = ({ c, config, session, found, sent }: FormRequest, problem: Problem) =>
  versionPage(c, config, session, found, { sent, ...problem });

const actorOf = ({ c, session }: FormRequest, reason: string): VersionActor => ({
  actorId: session.account.id,
  reason,
  region: requestRegion(c),
  now: new Date(),
});

async function hide(request: FormRequest): Promise<Response> {
  const { c, config, found, sent } = request;
  const { revision, page: seen } = found;
  const conflict = async (now: Found) => {
    if (now.range.some((v) => !v.hidden))
      return answer(
        { ...request, found: now },
        {
          errors: [
            'This page or its history changed while you had the form open. Your reason is still here. Check the list of versions, then send the form again.',
          ],
          status: 409,
        },
      );
    return now.isCurrent
      ? reasonBack(c, config, sent, 409, 'This is the current version now', [
          'Nothing has changed. Readers see this version on the page, so you can’t hide it. Edit the page first.',
          html`<a href="${hideVersionPath(revision.id)}">Back to this version</a>`,
        ])
      : reasonBack(c, config, sent, 409, 'This version is already hidden', [
          'There’s nothing left to do.',
          html`<a href="${hideVersionPath(revision.id)}">See who hid it</a>`,
        ]);
  };
  const offered = found.range.filter((v) => !v.hidden);
  if (!offered.length || sent.state !== seen.token) return conflict(found);
  const chosen = offered.filter((v) => sent.ticked.has(v.id));
  const { reason, errors } = checkHiding(
    chosen.map((v) => v.id),
    sent.reason,
  );
  const problem = problemWith(request, errors);
  if (problem) return problem;

  const renders = staleAfter(config, chosen);
  const outcome = await new D1HiddenVersions(c.env.DB).hide(
    seen,
    chosen.map((v) => v.id),
    actorOf(request, reason),
    renders,
  );
  if (outcome.status === 'refused') return notAllowed(c, config, sent);
  if (outcome.status === 'conflict') return conflict(await findAgain(c, found));
  const waiting = await renderHeld(await publishDeps(c, config), outcome.version, renders.targets);
  return page(
    c,
    renderVersionsHidden(await appContext(c, config), {
      slug: revision.slug,
      // The moderator can have left out the version that the form was about.
      revisionId: (chosen.find((v) => v.id === revision.id) ?? chosen[0] ?? revision).id,
      count: chosen.length,
      isPublished: seen.currentRevisionId !== null,
      followsLater: waiting.length > 0,
    }),
  );
}

async function showAgain(request: FormRequest): Promise<Response> {
  const { c, config, found, sent } = request;
  const { revision } = found;
  const conflict = async (now: Found) =>
    now.revision.hidden
      ? answer(
          { ...request, found: now },
          {
            errors: [
              'Someone else changed this version while you had it open. Your reason is still here. Look at the past changes, then send the form again.',
            ],
            status: 409,
          },
        )
      : reasonBack(c, config, sent, 409, 'This version isn’t hidden anymore', [
          'There’s nothing left to do.',
          html`<a href="${hideVersionPath(revision.id)}">See who showed it again</a>`,
        ]);
  if (!revision.hidden || sent.state !== found.lastChange) return conflict(found);
  const { reason, errors } = checkReason(sent.reason, 'moderators');
  const problem = problemWith(request, errors);
  if (problem) return problem;
  const renders = staleAfter(config, [revision]);
  const outcome = await new D1HiddenVersions(c.env.DB).show(
    revision.id,
    sent.state,
    actorOf(request, reason),
    renders,
  );
  if (outcome.status === 'refused') return notAllowed(c, config, sent);
  if (outcome.status === 'conflict') return conflict(await findAgain(c, found));
  const waiting = await renderHeld(await publishDeps(c, config), outcome.version, renders.targets);
  return waiting.length
    ? page(c, renderVersionShown(await appContext(c, config), revision))
    : c.redirect(hideVersionPath(revision.id), 303);
}

/** Shows a hidden text once. Opening the page again doesn't, so nobody reads it by accident. */
async function read(request: FormRequest): Promise<Response> {
  const { c, config, session, found, sent } = request;
  const { revision } = found;
  const problem = problemWith(request, []);
  if (problem) return problem;
  const outcome = await new D1HiddenVersions(c.env.DB).read(revision.id, actorOf(request, ''));
  if (outcome.status === 'refused') return notAllowed(c, config, sent);
  // It isn't hidden anymore, and the page says who showed it again.
  if (outcome.status === 'conflict') return c.redirect(hideVersionPath(revision.id), 303);
  return versionPage(c, config, session, await findAgain(c, found), undefined, outcome.text);
}

/** The stored pages that show the summary of a published version. No page shows the others. */
function staleAfter(config: GazetteerConfig, versions: readonly RevisionSummary[]) {
  const routes = routesFor(config);
  const targets = versions.some((v) => v.status === 'published')
    ? ([{ kind: 'home' }, { kind: 'recent' }] as const).map((target): QueuedTarget => ({
        key: routes.targetKey(target),
        target,
      }))
    : [];
  return { targets, heldUntil: Date.now() + FIRST_RETRY_MS };
}

async function findVersion(c: AppCtx, id: string): Promise<Found | null> {
  const known = await new D1PageRepository(c.env.DB).getRevisionSummary(id);
  if (!known) return null;
  const hidden = new D1HiddenVersions(c.env.DB);
  // The state of the page comes first. If something changes after it, the form is out of date.
  const versions = await hidden.versionsOf(known.slug);
  const [range, { changes, last }] = await Promise.all([
    hidden.withText(versions, id),
    hidden.changesOf(id),
  ]);
  return {
    revision: versions.versions.find((v) => v.id === id) ?? known,
    page: versions,
    isCurrent: versions.currentRevisionId === id,
    range,
    changes,
    lastChange: last,
  };
}

/** The same version, as it is now. */
const findAgain = async (c: AppCtx, found: Found) =>
  (await findVersion(c, found.revision.id)) ?? found;

async function versionPage(
  c: AppCtx,
  config: GazetteerConfig,
  { account }: Session,
  { revision, page: seen, isCurrent, range, changes, lastChange }: Found,
  answer?: Problem & { sent: SentForm },
  text?: HiddenText,
) {
  const repo = new D1PageRepository(c.env.DB);
  const { id, slug } = revision;
  const [published, version, parent] = await Promise.all([
    loadPublished(repo, slug),
    repo.getRevision(id),
    revision.parentRevisionId ? repo.getRevision(revision.parentRevisionId) : null,
  ]);
  const lines = (): LinesOnPage => {
    if (revision.status !== 'published' && !revision.combinedAs) return { kind: 'never-live' };
    if (!version || version.hidden || parent?.hidden) return { kind: 'unknown' };
    return {
      kind: 'lines',
      lines: addedLinesStillIn(published?.source ?? '', parent?.source ?? '', version.source),
    };
  };
  const sent = answer?.sent;
  // A box that someone unchecked stays unchecked, and a version that is new in the list is checked.
  const isTicked = (v: RevisionSummary) =>
    sent?.action !== 'hide' || !sent.listed.has(v.id) || sent.ticked.has(v.id);
  const shown: SentHiding | undefined = answer && {
    action: answer.sent.action,
    reason: answer.sent.reason,
    errors: answer.errors,
  };
  return page(
    c,
    renderHideVersion(await appContext(c, config), {
      slug,
      title:
        published?.page.title ??
        titleInSource(version && !version.hidden ? version.source : '', slug),
      pagePath: published && routesFor(config).pagePath(slug),
      revision,
      isCurrent,
      offered: range.filter((v) => !v.hidden).map((v) => ({ ...v, isTicked: isTicked(v) })),
      alreadyHidden: range.filter((v) => v.hidden && v.id !== id),
      linesOnPage: lines(),
      state: seen.token,
      changes,
      ...(text && { text }),
      mayRead: revision.hidden === true && canReadHiddenVersions(account.trustLevel),
      ...(revision.hidden &&
        canShowVersions(account.trustLevel) && { showAgain: { state: lastChange ?? '' } }),
      ...(shown && { sent: shown }),
    }),
    answer?.status,
  );
}

function sentForm(body: Record<string, unknown>): SentForm {
  const action = field(body.action);
  const all = (name: string) => new Set([body[name]].flat().map(field).filter(Boolean));
  return {
    csrf: body.csrf,
    action: action === 'show' || action === 'read' ? action : 'hide',
    reason: field(body.reason),
    state: field(body.state),
    listed: all('listed'),
    ticked: all('version'),
  };
}

/** For a form that makes no sense anymore: what happened, and the reason that someone typed. */
async function reasonBack(
  c: AppCtx,
  config: GazetteerConfig,
  { reason }: SentForm,
  status: 401 | 403 | 409,
  title: string,
  paragraphs: Parameters<typeof renderLostText>[1]['paragraphs'],
) {
  // The role can have changed a moment ago, and the menu would still show the old one.
  const ctx = await appContext(c, config, { withMenu: status !== 403 });
  return page(
    c,
    renderLostText(ctx, { title, path: c.req.path, paragraphs, text: reason }),
    status,
  );
}

const notAllowed = (c: AppCtx, config: GazetteerConfig, sent: SentForm | null) =>
  reasonBack(c, config, sent ?? sentForm({}), 403, 'Your account can’t do this', [
    'Only moderators and admins can hide old versions of a page, and only admins can read them or show them again.',
  ]);
