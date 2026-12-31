import type {
  GazetteerConfig,
  Photo,
  PhotoChanges,
  PhotoCorrector,
  PhotoFormFields,
  WaitingCorrection,
} from '@local-gazetteer/core';
import {
  areSameChanges,
  canReviewCorrection,
  changedDetails,
  changesToKeep,
  checkOptionalReason,
  checkPhotoCorrection,
  checkPhotoCorrectionForm,
  decidePhotoCorrection,
  editLimit,
  isPhotoId,
  photoCorrector,
  photoFormOf,
  photoPath,
  waitInWords,
} from '@local-gazetteer/core';
import {
  OWN_PHOTOS_PATH,
  PHOTOS_PATH,
  REVIEW_PATH,
  correctPhotoPath,
  html,
  moderatedPhotoPath,
  ownPhotoPath,
  renderCorrectPhoto,
  renderLostText,
  renderMessage,
  renderRefusedForm,
  renderReviewCorrection,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import type { Account } from './accounts.js';
import { D1AccountRepository, mayReview } from './accounts.js';
import { field } from './auth-routes.js';
import { createPublishDeps } from './deps.js';
import { edgeCache } from './edit-routes.js';
import { SESSION_CHANGED, signedOut } from './own-account-routes.js';
import { D1PhotoRepository } from './photo-repository.js';
import { BUSY, busy, findPhoto, notAllowed, ownPhotoPage } from './photo-routes.js';
import { changePhotoDetails } from './photo-store.js';
import { randomId } from './random-id.js';
import type { Slot } from './rate-limiter.js';
import { D1RateLimiter } from './rate-limiter.js';
import type { AppCtx, AppEnv } from './session.js';
import { appContext, csrfMatches, page, redirectToSignIn, requestRegion } from './session.js';

/** Where people correct the details of a photo, and review the corrections of others (decision 0024). */
export function registerPhotoCorrectionRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  // One address for the uploader and for moderators, because the public page of the photo links to
  // it and is the same for everyone.
  app.get(`${OWN_PHOTOS_PATH}/:id/correct`, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    const id = c.req.param('id');
    const found = await toCorrect(c, config, session.account, id);
    if (!found) return mayNotCorrect(c, config, session.account, id);
    const { photo, by, waiting } = found;
    // The uploader goes on with the correction that waits, because the new one replaces it.
    const mine = by === 'uploader' && waiting ? checkPhotoCorrection(photo, waiting.changes) : null;
    return correctPage(c, config, found, {
      fields: photoFormOf(mine?.ok ? mine.details : photo),
      startsFrom: mine?.ok ? 'correction' : 'photo',
    });
  });
  app.post(`${OWN_PHOTOS_PATH}/:id/correct`, (c) => correct(c, config, c.req.param('id')));

  // The address of the form on the page of the photo, for example after a reload of its answer.
  app.get(`${OWN_PHOTOS_PATH}/:id/withdraw`, (c) => {
    const id = c.req.param('id');
    return isPhotoId(id) ? c.redirect(ownPhotoPath(id), 303) : c.notFound();
  });
  app.post(`${OWN_PHOTOS_PATH}/:id/withdraw`, (c) => withdraw(c, config, c.req.param('id')));

  app.get(`${PHOTOS_PATH}/:id/correction`, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    if (!mayReview(session.account)) return notAllowed(c, config);
    const id = c.req.param('id');
    if (!isPhotoId(id)) return c.notFound();
    const photo = await findPhoto(c, id);
    const correction = photo && (await new D1PhotoRepository(c.env.DB).waitingCorrection(id));
    // The same answer whether or not there is a photo, because not every reviewer may know that.
    if (!correction || !canReviewCorrection(session.account, photo))
      return c.redirect(REVIEW_PATH, 303);
    return page(c, renderReviewCorrection(await appContext(c, config), { photo, correction }));
  });
  app.post(`${PHOTOS_PATH}/:id/correction`, (c) => review(c, config, c.req.param('id')));
}

// The form

/** A photo that this account can correct, with everything that decides how. */
interface ToCorrect {
  photo: Photo;
  by: PhotoCorrector;
  waiting: WaitingCorrection | null;
  /** What happens to a correction by this account. */
  decision: 'published' | 'waiting';
}

async function toCorrect(
  c: AppCtx,
  config: GazetteerConfig,
  account: Account,
  id: string,
): Promise<ToCorrect | null> {
  const photo = await findPhoto(c, id);
  const by = photo && photoCorrector(account, photo);
  if (!photo || !by) return null;
  const [waiting, standing] = await Promise.all([
    new D1PhotoRepository(c.env.DB).waitingCorrection(id),
    new D1AccountRepository(c.env.DB).standing(account),
  ]);
  const decision = decidePhotoCorrection(photo, standing, config.moderation);
  // An admin suspended the account during this request.
  return decision === 'refused' ? null : { photo, by, waiting, decision };
}

interface SentCorrection {
  fields: PhotoFormFields;
  errors?: readonly string[];
  /** For a form that nobody sent yet. */
  startsFrom?: 'correction' | 'photo';
  /** What the form would change, to show next to a photo that changed meanwhile. */
  changes?: PhotoChanges | undefined;
}

type FormStatus = 200 | 403 | 409 | 422 | 429 | 503;

async function correctPage(
  c: AppCtx,
  config: GazetteerConfig,
  { photo, by, waiting, decision }: ToCorrect,
  sent: SentCorrection,
  status: FormStatus = 200,
) {
  const view = {
    photo,
    by,
    needsReview: decision === 'waiting',
    hasWaiting: waiting !== null,
    ...sent,
  };
  return page(c, renderCorrectPhoto(await appContext(c, config), view), status);
}

/** For someone who followed the link on the public page, or whose photo left the site. */
async function mayNotCorrect(c: AppCtx, config: GazetteerConfig, account: Account, id: string) {
  const photo = await findPhoto(c, id);
  const isOwn = photo?.uploaderId === account.id;
  if (!photo || (!isOwn && photo.status !== 'published')) return c.notFound();
  if (photo.status === 'deleted') return c.redirect(ownPhotoPath(id), 303);
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title: 'You can’t correct this photo',
      path: c.req.path,
      paragraphs: isOwn
        ? [
            'Your photo isn’t on the site right now, so only a moderator can correct its details.',
            html`<a href="${ownPhotoPath(id)}">Back to your photo</a>`,
          ]
        : [
            'Only the person who uploaded it and the site’s moderators can correct its details.',
            html`<a href="${photoPath(id)}">Back to the photo</a>`,
          ],
    }),
    403,
  );
}

async function correct(c: AppCtx, config: GazetteerConfig, id: string) {
  const session = c.get('session');
  const body = await c.req.parseBody();
  if (!isPhotoId(id)) return c.notFound();
  if (!session)
    return page(
      c,
      renderRefusedForm(await appContext(c, config), {
        path: c.req.path,
        reason: 'You’re signed out, so your correction isn’t saved. Sign in, then come back.',
        sent: Object.entries(body).map(([name, value]) => [name, field(value)] as const),
        signInNext: correctPhotoPath(id),
      }),
      401,
    );
  const { account } = session;
  const fields: PhotoFormFields = {
    description: field(body.description),
    caption: field(body.caption),
    maker: field(body.maker),
    author: field(body.author),
    license: field(body.license),
    sourceUrl: field(body.sourceUrl),
  };
  // This says nothing about the photo, only what the person sent.
  const lost = async () =>
    page(
      c,
      renderLostText(await appContext(c, config), {
        title: 'Your correction isn’t saved',
        path: c.req.path,
        paragraphs: [
          'You can’t correct this photo now. It may have left the site, or an admin changed your account.',
        ],
        text: textOf(fields),
      }),
      403,
    );
  const found = await toCorrect(c, config, account, id);
  if (!found) return lost();
  const { photo, by, waiting, decision } = found;
  const failed = (status: FormStatus, ...errors: string[]) =>
    correctPage(c, config, found, { fields, errors }, status);
  const isStale = field(body.version) !== String(photo.version);
  const changedMeanwhile = async (now: ToCorrect | null) => {
    if (!now) return lost();
    const current = withMakerNow(now, fields);
    const again = checkPhotoCorrectionForm(now.photo, current, {
      by: now.by,
      siteLicense: config.site.contentLicense,
    });
    const errors = [
      'Someone reviewed or changed this photo while you had this page open, so your correction isn’t saved yet. Check what it changes now, then send it again.',
      ...(again.ok ? [] : again.errors),
    ];
    const differences = again.ok ? changesToKeep(now.photo, again) : undefined;
    return correctPage(c, config, now, { fields: current, errors, changes: differences }, 409);
  };
  if (!csrfMatches(session, body.csrf))
    // The new form has the version of the photo now, so this has to show what changed.
    return isStale
      ? changedMeanwhile(found)
      : failed(
          403,
          'Your session changed while this page was open. Check your text, then send it again.',
        );

  const checked = checkPhotoCorrectionForm(photo, fields, {
    by,
    siteLicense: config.site.contentLicense,
  });
  const done = by === 'uploader' ? ownPhotoPath(id) : moderatedPhotoPath(id);
  const changes = checked.ok ? changesToKeep(photo, checked) : null;
  if (checked.ok && changes) {
    // The same form again, for example after an answer that got lost, or nothing to change.
    const isWaiting = by === 'uploader' && waiting !== null;
    if (isWaiting && decision === 'waiting' && areSameChanges(changes, waiting.changes))
      return c.redirect(done, 303);
    if (!checked.changed.length && !isWaiting) return c.redirect(done, 303);
    if (!checked.changed.length)
      return failed(
        422,
        'The photo says all of this already. If you don’t want your correction anymore, withdraw it on the page of your photo.',
      );
  }
  if (isStale) return changedMeanwhile(found);
  if (!checked.ok || !changes) return failed(422, ...(checked.ok ? [] : checked.errors));

  // This reads the vocabulary. It comes before the limit, so a failure here takes no slot.
  const deps = await createPublishDeps(c.env, config, {
    origin: config.site.origin,
    cache: edgeCache(),
  });
  const limiter = new D1RateLimiter(c.env.DB);
  const rule = editLimit(account.trustLevel);
  let slot: Slot | null = null;
  try {
    slot = await limiter.take(`correction:${account.id}`, rule, new Date());
  } catch (error) {
    // As for an edit: one correction too many does less harm than losing one.
    console.error('the rate limit of corrections failed, so the correction goes on', error);
  }
  if (slot?.allowed === false) {
    c.header('retry-after', String(slot.retryAfter));
    return failed(
      429,
      `You’ve reached your limit of ${rule.requests} photo corrections an hour. Try again in ${waitInWords(slot.retryAfter)}.`,
    );
  }

  const actor = { actorId: account.id, region: requestRegion(c) };
  const propose = () =>
    deps.photos.propose(
      photo,
      { id: randomId(), changes, fields: checked.changed },
      { ...actor, now: deps.now(), newId: deps.newId },
    );
  const apply = () =>
    changePhotoDetails(
      deps,
      photo,
      checked,
      actor,
      // A new account can be here because it has enough published edits.
      by === 'uploader' ? { as: by, newPublishes: account.trustLevel === 'new' } : { as: by },
    ).catch(busy);
  let outcome = await (decision === 'waiting' ? propose() : apply());
  // The account is a new one by now, so someone looks at the correction first.
  if (
    outcome !== 'busy' &&
    outcome.status === 'refused' &&
    decision === 'published' &&
    by === 'uploader' &&
    photo.status === 'published'
  )
    outcome = await propose();
  if (outcome === 'busy' || outcome.status === 'refused' || outcome.status === 'conflict') {
    if (slot) await limiter.release(slot);
    if (outcome === 'busy') return failed(503, BUSY);
    if (outcome.status === 'refused') return lost();
    const now = await new D1AccountRepository(c.env.DB).find(account.id);
    return changedMeanwhile(now && (await toCorrect(c, config, now, id)));
  }
  if ('waiting' in outcome && outcome.waiting.length)
    return pagesFollow(c, config, 'The details are corrected', {
      path: done,
      label: 'Back to the photo',
    });
  return c.redirect(done, 303);
}

/** What someone sent, to copy. The names are those of the fields in the form. */
function textOf({ description, caption, author, license, sourceUrl }: PhotoFormFields): string {
  return [
    ['What does the photo show?', description],
    ['Caption:', caption],
    ['Maker’s name:', author],
    ['License or permission:', license],
    ['Where is the original?', sourceUrl],
  ]
    .filter(([, value]) => value)
    .map((line) => line.join(' '))
    .join('\n');
}

/**
 * A moderator opened the form of an own photo, and someone else made it by now. The moderator can't
 * say otherwise and never saw these fields, so they come from the photo.
 */
function withMakerNow({ photo, by }: ToCorrect, sent: PhotoFormFields): PhotoFormFields {
  if (by !== 'moderator' || photo.author === null || sent.maker !== 'own') return sent;
  return { ...photoFormOf(photo), description: sent.description, caption: sent.caption };
}

/** The correction is saved, but some stored pages could not be updated yet. */
async function pagesFollow(
  c: AppCtx,
  config: GazetteerConfig,
  title: string,
  next: { path: string; label: string },
) {
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title,
      path: c.req.path,
      paragraphs: [
        'Some pages still show the old details. The site updates them automatically, usually within an hour.',
        html`<a href="${next.path}">${next.label}</a>`,
      ],
    }),
  );
}

// A correction that waits

/** Takes back a correction for the person who sent it, from wherever they are. */
async function withdraw(c: AppCtx, config: GazetteerConfig, id: string) {
  const session = c.get('session');
  const body = await c.req.parseBody();
  const nobody = () => signedOut(c, config, 'Your correction wasn’t withdrawn.');
  if (!session) return nobody();
  const photo = await findPhoto(c, id);
  if (photo?.uploaderId !== session.account.id) return c.notFound();
  const photos = new D1PhotoRepository(c.env.DB);
  const waiting = await photos.waitingCorrection(id);
  const done = ownPhotoPath(id);
  if (!waiting) return c.redirect(done, 303);
  if (!csrfMatches(session, body.csrf))
    return ownPhotoPage(c, config, photo, [SESSION_CHANGED], 403);
  const newer = () =>
    ownPhotoPage(
      c,
      config,
      photo,
      ['You sent a newer correction after you opened this page, so nothing is withdrawn yet.'],
      409,
    );
  if (field(body.correction) !== waiting.id) return newer();
  const outcome = await photos.dropCorrection(
    id,
    { id: waiting.id, fields: changedDetails(photo, waiting.changes) },
    'withdraw-correction',
    {
      actorId: session.account.id,
      reason: '',
      region: requestRegion(c),
      now: new Date(),
      newId: () => crypto.randomUUID(),
    },
  );
  // An admin suspended the account during this request.
  if (outcome.status === 'refused') return nobody();
  // Someone decided a moment ago, or a newer one arrived. The page shows which.
  if (outcome.status === 'conflict' && (await photos.waitingCorrection(id))) return newer();
  return c.redirect(done, 303);
}

async function review(c: AppCtx, config: GazetteerConfig, id: string) {
  const session = c.get('session');
  const body = await c.req.parseBody();
  const action = field(body.action);
  if (!isPhotoId(id) || (action !== 'approve' && action !== 'reject')) return c.notFound();
  if (!session)
    return page(
      c,
      renderRefusedForm(await appContext(c, config), {
        path: c.req.path,
        reason: 'You’re signed out, so nothing happened. Sign in, then come back.',
        sent: Object.entries(body).map(([name, value]) => [name, field(value)] as const),
        signInNext: REVIEW_PATH,
      }),
      401,
    );
  const { account } = session;
  if (!mayReview(account)) return notAllowed(c, config);
  const photos = new D1PhotoRepository(c.env.DB);
  const read = async () => {
    const [photo, correction] = await Promise.all([findPhoto(c, id), photos.waitingCorrection(id)]);
    return photo && correction && canReviewCorrection(account, photo)
      ? { photo, correction }
      : null;
  };
  const show = async (
    found: Awaited<ReturnType<typeof read>>,
    status: 403 | 409 | 422 | 503,
    ...errors: string[]
  ) => {
    if (!found) return noLongerWaiting(c, config);
    const view = { ...found, sent: { reason: field(body.reason), errors } };
    return page(c, renderReviewCorrection(await appContext(c, config), view), status);
  };
  const NEWER =
    'There’s a newer correction, or the photo changed, since you opened this page, so nothing happened. Look at it again.';
  const found = await read();
  if (!found) return noLongerWaiting(c, config);
  const { photo, correction } = found;
  if (!csrfMatches(session, body.csrf)) return show(found, 403, SESSION_CHANGED);
  if (field(body.correction) !== correction.id) return show(found, 409, NEWER);
  const actor = { actorId: account.id, region: requestRegion(c) };

  if (action === 'reject') {
    const { reason, errors } = checkOptionalReason(field(body.reason));
    if (errors.length) return show(found, 422, ...errors);
    const outcome = await photos.dropCorrection(
      id,
      { id: correction.id, fields: changedDetails(photo, correction.changes) },
      'reject-correction',
      { ...actor, reason, now: new Date(), newId: () => crypto.randomUUID() },
    );
    if (outcome.status === 'refused') return notAllowed(c, config, { withMenu: false });
    if (outcome.status === 'conflict') return show(await read(), 409, NEWER);
    return c.redirect(REVIEW_PATH, 303);
  }

  // The reviewer saw other old values, or none that are different now.
  if (field(body.version) !== String(photo.version)) return show(found, 409, NEWER);
  const checked = checkPhotoCorrection(photo, correction.changes);
  if (!checked.ok) return show(found, 409, 'This correction no longer fits the photo.');
  const deps = await createPublishDeps(c.env, config, {
    origin: config.site.origin,
    cache: edgeCache(),
  });
  const outcome = await changePhotoDetails(deps, photo, checked, actor, {
    as: 'reviewer',
    correctionId: correction.id,
  }).catch(busy);
  if (outcome === 'busy') return show(found, 503, BUSY);
  if (outcome.status === 'refused') return notAllowed(c, config, { withMenu: false });
  if (outcome.status === 'conflict') return show(await read(), 409, NEWER);
  if ('waiting' in outcome && outcome.waiting.length)
    return pagesFollow(c, config, 'The correction is approved', {
      path: REVIEW_PATH,
      label: 'Back to the review queue',
    });
  return c.redirect(REVIEW_PATH, 303);
}

/** Someone decided, or the uploader took it back, or the photo left the site. */
async function noLongerWaiting(c: AppCtx, config: GazetteerConfig) {
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title: 'There’s no correction for you to review',
      path: c.req.path,
      paragraphs: [
        'Someone else decided first, or the person who sent the correction withdrew it. Nothing happened.',
        html`<a href="${REVIEW_PATH}">Back to the review queue</a>`,
      ],
    }),
    409,
  );
}
