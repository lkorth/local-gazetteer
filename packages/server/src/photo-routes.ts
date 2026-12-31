import type {
  GazetteerConfig,
  Photo,
  PhotoAction,
  PhotoFile,
  PhotoFormFields,
} from '@local-gazetteer/core';
import {
  ALL_HTML_TAG,
  StalePlanError,
  MAX_PHOTO_BYTES,
  MAX_PHOTO_PIXELS,
  MAX_PHOTO_SIDE,
  PHOTO_FILE_PROBLEMS,
  PHOTO_PREFIX,
  canModeratePhotos,
  canReviewCorrection,
  canSeePhotoFiles,
  checkPhotoAction,
  checkPhotoForm,
  cleanPhoto,
  isPhotoAction,
  isPhotoId,
  PHOTO_FORMATS,
  pathCacheTag,
  photoActions,
  photoCorrector,
  photoFileFromName,
  photoFileInPath,
  photoFileName,
  photoFilesFor,
  photoFilePath,
  photoLimit,
  waitInWords,
} from '@local-gazetteer/core';
import type { SentPhotoDecision } from '@local-gazetteer/render';
import {
  NEW_PHOTO_PATH,
  OWN_PHOTOS_PATH,
  PHOTOS_PATH,
  REVIEW_PATH,
  html,
  moderatedPhotoPath,
  ownPhotoPath,
  photoLineField,
  renderDeleteOwnPhoto,
  renderMessage,
  renderModeratedPhoto,
  renderModeratedPhotos,
  renderOwnPhoto,
  renderOwnPhotos,
  renderPhotoForm,
  renderUnsavedPhotoDecision,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import type { Account } from './accounts.js';
import { D1AccountRepository, mayReview } from './accounts.js';
import { field } from './auth-routes.js';
import { createPublishDeps } from './deps.js';
import { UPDATES_LATER, edgeCache } from './edit-routes.js';
import type { ReadPhoto } from './photo-form.js';
import { MAX_DISCARDED_BYTES, photoFormOf } from './photo-form.js';
import { SESSION_CHANGED, signedOut } from './own-account-routes.js';
import { D1PhotoRepository } from './photo-repository.js';
import type { StoreOutcome } from './photo-store.js';
import {
  PhotoSizesError,
  changePhoto,
  findPhotoFile,
  hasFiles,
  photoFileEtag,
  readPhotoFile,
  storePhoto,
} from './photo-store.js';
import type { Slot } from './rate-limiter.js';
import { D1RateLimiter } from './rate-limiter.js';
import { EDGE_TTL_SECONDS, cacheKeyFor, matchesEtag } from './serve.js';
import type { AppCtx, AppEnv } from './session.js';
import { appContext, csrfMatches, page, redirectToSignIn, requestRegion } from './session.js';

/** How long a browser shows a photo without asking again, also after a moderator removed it. */
const BROWSER_SECONDS = 5 * 60;

const PHOTOS_PER_PAGE = 30;
const NO_STORE = { 'cache-control': 'no-store' };

const COPIES_REMAIN =
  'The site couldn’t remove every copy of the photo yet, so some readers may still see it. It tries again automatically, usually within an hour.';

export const BUSY = 'The site is very busy right now, so nothing happened. Try again in a moment.';

/** Other changes of the site kept coming in between, so the decision is not stored. */
export function busy(error: unknown): 'busy' {
  if (error instanceof StalePlanError) return 'busy';
  throw error;
}

/** The photos of the site (decision 0024): the upload, the files, and what moderators do. */
export function registerPhotoRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  registerPublicFiles(app, config);
  registerOwnPhotos(app, config);
  registerModeration(app, config);
}

// The files that everyone may see

/**
 * The files of public photos. The page of a photo is a stored page like any other.
 *
 * The edge answers most requests. For the others the database decides, so the address of a photo
 * that waits or was removed answers as if it did not exist.
 */
function registerPublicFiles(app: Hono<AppEnv>, config: GazetteerConfig): void {
  app.get(`${PHOTO_PREFIX}:file{[0-9a-f]+-[0-9]+\\.(?:webp|jpg)}`, async (c) => {
    const { path } = c.req;
    const asked = photoFileInPath(path);
    if (!asked) return c.text('This photo is not here.', 404, NO_STORE);
    const cache = edgeCache();
    const cacheKey = cacheKeyFor(config.site.origin, path);
    let stored = await cache?.match(cacheKey);
    if (!stored) {
      const photos = new D1PhotoRepository(c.env.DB);
      const widths = await photos.publicWidths(asked.id);
      const [file, instead] = widths ? photoFilesFor(widths, asked) : [];
      if (!file) return c.text('This photo is not here.', 404, NO_STORE);
      const redirectTo = (other: PhotoFile) => {
        c.header('cache-control', 'no-store');
        return c.redirect(photoFilePath(asked.id, other), 302);
      };
      // A page from before the sizes changed.
      if (photoFileName(file) !== photoFileName(asked)) return redirectTo(file);
      const object = await readPhotoFile(c.env.CONTENT, asked.id, file);
      // A photo without its JPEG file.
      if (!object && instead) return redirectTo(instead);
      if (!object) return c.text('This photo is not here.', 404, NO_STORE);
      stored = new Response(object.body, {
        headers: {
          'content-type': PHOTO_FORMATS[file.format],
          'content-length': String(object.size),
          etag: object.httpEtag,
          'cache-control': `public, max-age=${EDGE_TTL_SECONDS}`,
          'cache-tag': [ALL_HTML_TAG, pathCacheTag(path)].join(','),
        },
      });
      if (cache)
        c.executionCtx.waitUntil(
          keepPhotoAtEdge(cache, cacheKey, stored.clone(), async () => {
            const [now, etag] = await Promise.all([
              photos.publicWidths(asked.id),
              photoFileEtag(c.env.CONTENT, asked.id, file),
            ]);
            const isNamed = file.format === 'jpg' || now?.includes(file.width) === true;
            return now !== null && isNamed && etag === object.httpEtag;
          }),
        );
    }
    const headers = new Headers(stored.headers);
    headers.set('cache-control', `public, max-age=${BROWSER_SECONDS}`);
    headers.delete('cache-tag');
    const notModified = matchesEtag(
      c.req.header('if-none-match') ?? null,
      headers.get('etag') ?? '',
    );
    if (notModified || c.req.method === 'HEAD') {
      void stored.body?.cancel();
      return new Response(null, { status: notModified ? 304 : 200, headers });
    }
    return new Response(stored.body, { headers });
  });
}

/**
 * Stores a file at the edge, unless the photo changed meanwhile. The check comes after the write,
 * for the reason that `keepAtEdge` in serve.ts gives.
 */
async function keepPhotoAtEdge(
  cache: Cache,
  cacheKey: Request,
  response: Response,
  isCurrent: () => Promise<boolean>,
): Promise<void> {
  try {
    await cache.put(cacheKey, response);
    if (!(await isCurrent().catch(() => false)))
      await cache.delete(cacheKey).catch(() => cache.delete(cacheKey));
  } catch (error) {
    console.error('keeping a photo at the edge failed', error);
  }
}

/** One file of a photo for someone who may see it before or after it is public. */
async function privateFile(c: AppCtx, photo: Photo) {
  const asked = photoFileFromName(c.req.param('file') ?? '');
  const found = asked && (await findPhotoFile(c.env.CONTENT, photo, asked));
  if (!found) return c.text('This photo is not here.', 404, NO_STORE);
  const { file, object } = found;
  const headers = {
    'content-type': PHOTO_FORMATS[file.format],
    'content-length': String(object.size),
    ...NO_STORE,
  };
  if (c.req.method !== 'HEAD') return new Response(object.body, { headers });
  void object.body.cancel();
  return new Response(null, { headers });
}

// The pages of the uploader

function registerOwnPhotos(app: Hono<AppEnv>, config: GazetteerConfig): void {
  app.get(OWN_PHOTOS_PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    const { photos, ...pages } = await photoList(c, session.account.id);
    return page(c, renderOwnPhotos(await appContext(c, config), { photos, ...pages }));
  });

  app.get(NEW_PHOTO_PATH, async (c) => {
    const session = c.get('session');
    return session ? photoFormPage(c, config) : redirectToSignIn(c);
  });

  app.post(NEW_PHOTO_PATH, (c) => upload(c, config));

  app.get(`${OWN_PHOTOS_PATH}/:id`, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    const photo = await findPhoto(c, c.req.param('id'));
    if (photo?.uploaderId !== session.account.id) return c.notFound();
    return ownPhotoPage(c, config, photo);
  });

  app.get(`${OWN_PHOTOS_PATH}/:id/delete`, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    const photo = await findPhoto(c, c.req.param('id'));
    if (photo?.uploaderId !== session.account.id) return c.notFound();
    if (photo.status === 'deleted') return c.redirect(ownPhotoPath(photo.id), 303);
    const pages = await new D1PhotoRepository(c.env.DB).pagesWith(photo.id);
    return page(c, renderDeleteOwnPhoto(await appContext(c, config), photo, pages));
  });

  app.post(`${OWN_PHOTOS_PATH}/:id/delete`, (c) => deleteOwn(c, config, c.req.param('id')));

  app.get(`${OWN_PHOTOS_PATH}/:id/:file{[0-9]+\\.(?:webp|jpg)}`, async (c) => {
    const session = c.get('session');
    const photo = session && (await findPhoto(c, c.req.param('id')));
    const isOwn = photo?.uploaderId === session?.account.id;
    if (!photo || !isOwn || !['waiting', 'published'].includes(photo.status))
      return c.text('This photo is not here.', 404, NO_STORE);
    return privateFile(c, photo);
  });
}

/** The page of a photo for its uploader. `errors` say why something there did not happen. */
export async function ownPhotoPage(
  c: AppCtx,
  config: GazetteerConfig,
  photo: Photo,
  errors: readonly string[] = [],
  status: 200 | 403 | 409 = 200,
) {
  const photos = new D1PhotoRepository(c.env.DB);
  const isDeleted = photo.status === 'deleted';
  const [filesRemain, correction, rejection] = await Promise.all([
    isDeleted && hasFiles(c.env.CONTENT, photo.id),
    photos.waitingCorrection(photo.id),
    isDeleted ? null : photos.lastRejection(photo),
  ]);
  const session = c.get('session');
  const canCorrect = session !== null && photoCorrector(session.account, photo) !== null;
  return page(
    c,
    renderOwnPhoto(await appContext(c, config), photo, {
      filesRemain,
      canCorrect,
      correction,
      rejection,
      errors,
    }),
    status,
  );
}

/**
 * Deletes a photo for the person who sent it, in whatever state it is. Nobody can bring it back.
 */
async function deleteOwn(c: AppCtx, config: GazetteerConfig, id: string) {
  const session = c.get('session');
  const body = await c.req.parseBody();
  const nobody = () => signedOut(c, config, 'Your photo wasn’t deleted.');
  if (!session) return nobody();
  const photo = await findPhoto(c, id);
  if (photo?.uploaderId !== session.account.id) return c.notFound();
  const done = ownPhotoPath(id);
  if (photo.status === 'deleted') return c.redirect(done, 303);
  const ask = async (status: 403 | 409 | 503, from: Photo, error: string) => {
    const pages = await new D1PhotoRepository(c.env.DB).pagesWith(id);
    return page(c, renderDeleteOwnPhoto(await appContext(c, config), from, pages, [error]), status);
  };
  if (!csrfMatches(session, body.csrf)) return ask(403, photo, SESSION_CHANGED);
  // The page said what readers see of the photo, and that is different now.
  const changed = (now: Photo) =>
    ask(
      409,
      now,
      'Someone reviewed or changed this photo while you had this page open, so it isn’t deleted yet.',
    );
  if (field(body.version) !== String(photo.version)) return changed(photo);

  const deps = await createPublishDeps(c.env, config, {
    origin: config.site.origin,
    cache: edgeCache(),
  });
  const outcome = await changePhoto(deps, photo, 'delete-own', {
    actorId: session.account.id,
    reason: '',
    region: requestRegion(c),
  }).catch(busy);
  if (outcome === 'busy') return ask(503, photo, BUSY);
  // An admin suspended the account during this request.
  if (outcome.status === 'refused') return nobody();
  if (outcome.status === 'conflict') {
    const now = await findPhoto(c, id);
    return now && now.status !== 'deleted' ? changed(now) : c.redirect(done, 303);
  }
  if ('waiting' in outcome && outcome.waiting.length)
    return page(
      c,
      renderMessage(await appContext(c, config), {
        title: 'Your photo has been deleted',
        path: c.req.path,
        paragraphs: [COPIES_REMAIN, html`<a href="${done}">Back to your photo</a>`],
      }),
    );
  return c.redirect(done, 303);
}

export async function findPhoto(c: AppCtx, id: string): Promise<Photo | null> {
  return isPhotoId(id) ? new D1PhotoRepository(c.env.DB).find(id) : null;
}

/** One page of the photos of an account, or of everyone. */
async function photoList(c: AppCtx, uploaderId?: string) {
  const asked = c.req.query('page') ?? '';
  const number = /^[1-9]\d{0,5}$/.test(asked) ? Number(asked) : 1;
  const photos = await new D1PhotoRepository(c.env.DB).latest(
    // One more than fits, to know if another page follows.
    { limit: PHOTOS_PER_PAGE + 1, offset: (number - 1) * PHOTOS_PER_PAGE },
    uploaderId,
  );
  return {
    photos: photos.slice(0, PHOTOS_PER_PAGE),
    page: number,
    hasNext: photos.length > PHOTOS_PER_PAGE,
  };
}

type FormStatus = 200 | 401 | 403 | 411 | 413 | 422 | 429 | 500 | 503;

/** The form for a new photo. After a problem, `sent` has what was typed. */
async function photoFormPage(
  c: AppCtx,
  config: GazetteerConfig,
  sent?: { fields: PhotoFormFields; errors: string[] },
  status: FormStatus = 200,
) {
  const ctx = await appContext(c, config);
  const isOn = c.env.IMAGES !== undefined;
  return c.html(renderPhotoForm(ctx, { isOn, ...sent }), status, NO_STORE);
}

async function upload(c: AppCtx, config: GazetteerConfig) {
  const session = c.get('session');
  const { fields, csrf, file, discardRest } = await photoFormOf(c);
  const sendBack = (status: FormStatus, errors: string[]) =>
    photoFormPage(c, config, { fields, errors }, status);
  // Until it is known who sends this, the server waits only for a form of the usual size.
  const refuseStranger = async (status: FormStatus, error: string) => {
    await discardRest();
    return sendBack(status, [error]);
  };
  const failed = async (status: FormStatus, ...errors: string[]) => {
    await discardRest(MAX_DISCARDED_BYTES);
    return sendBack(status, errors);
  };
  if (!session)
    return refuseStranger(
      401,
      'You’re signed out. Your text is still here. Sign in from another tab or window, then come back, choose the photo and press “Upload photo”. The first time only refreshes this form, so choose the photo and upload it once more.',
    );
  const { account } = session;
  if (!csrfMatches(session, csrf))
    return refuseStranger(
      403,
      'Your session changed while this page was open. Check your text, then upload the photo again.',
    );
  const images = c.env.IMAGES;
  if (!images) return failed(503, 'This site doesn’t accept photo uploads.');
  const checked = checkPhotoForm(fields, config.site.contentLicense);
  const errors = checked.ok ? [] : checked.errors;
  if (file.status !== 'ready')
    return failed(
      file.status === 'no-length' ? 411 : file.status === 'too-large' ? 413 : 422,
      PHOTO_FILE_PROBLEMS[file.status],
      ...errors,
    );
  if (!checked.ok) return failed(422, ...errors);

  // The slot comes before the file, so uploads at the same moment cannot pass the limit together.
  const limiter = new D1RateLimiter(c.env.DB);
  const rule = photoLimit(account.trustLevel);
  let slot: Slot;
  try {
    slot = await limiter.take(`photo:${account.id}`, rule, new Date());
  } catch (error) {
    // Photos cost money and someone's time, so without the limit there are none.
    console.error('the rate limit of photos failed, so the photo is refused', error);
    return failed(
      503,
      'The site can’t accept photo uploads right now. Try again in a few minutes.',
    );
  }
  if (!slot.allowed) {
    c.header('retry-after', String(slot.retryAfter));
    return failed(
      429,
      `You’ve reached your limit of ${rule.requests} photos a day. Try again in ${waitInWords(slot.retryAfter)}.`,
    );
  }
  const refused = async (problem: keyof typeof PHOTO_FILE_PROBLEMS) => {
    await limiter.release(slot);
    return failed(422, PHOTO_FILE_PROBLEMS[problem]);
  };
  const received = await file.read().catch((error: unknown): ReadPhoto => {
    console.error('an upload broke off', error);
    return { ok: false, problem: 'damaged' };
  });
  if (!received.ok) return refused(received.problem);
  if (received.bytes.length > MAX_PHOTO_BYTES) return refused('too-large');
  // Nothing has decoded the picture up to here. Its size comes from its headers.
  const clean = cleanPhoto(received.bytes);
  if (!clean.ok) return refused(clean.problem);
  const { photo } = clean;
  if (
    photo.width * photo.height > MAX_PHOTO_PIXELS ||
    Math.max(photo.width, photo.height) > MAX_PHOTO_SIDE
  )
    return refused('pixels');

  const deps = await createPublishDeps(c.env, config, {
    origin: config.site.origin,
    cache: edgeCache(),
  });
  const uploader = await new D1AccountRepository(c.env.DB).standing(account);
  let outcome: StoreOutcome;
  try {
    outcome = await storePhoto(deps, images, photo, checked.details, uploader);
  } catch (error) {
    if (!(error instanceof PhotoSizesError)) throw error;
    console.error(error.message, error.cause);
    if (error.reason === 'unreadable') return failed(422, PHOTO_FILE_PROBLEMS.damaged);
    await limiter.release(slot);
    return failed(
      503,
      'The site has reached its limit for processing photos this month. Try again next month, or ask the people who run this site.',
    );
  }
  if (!outcome.ok) return failed(403, 'Your account is suspended, so you can’t upload photos.');
  if (outcome.waiting.length) {
    const stored = await findPhoto(c, outcome.id);
    return page(
      c,
      renderMessage(await appContext(c, config), {
        title: 'Your photo is saved',
        path: NEW_PHOTO_PATH,
        paragraphs: [
          'Its page isn’t ready yet. The site adds it automatically, usually within an hour.',
          ...(stored ? [photoLineField(stored)] : []),
          html`<a href="${ownPhotoPath(outcome.id)}">Go to your photo</a>`,
        ],
      }),
    );
  }
  return c.redirect(ownPhotoPath(outcome.id), 303);
}

// The pages for reviewers, moderators and admins

function registerModeration(app: Hono<AppEnv>, config: GazetteerConfig): void {
  app.get(PHOTOS_PATH, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    if (!canModeratePhotos(session.account.trustLevel)) return notAllowed(c, config);
    const { photos, ...pages } = await photoList(c);
    return page(c, renderModeratedPhotos(await appContext(c, config), { photos, ...pages }));
  });

  app.get(`${PHOTOS_PATH}/:id`, async (c) => {
    const session = c.get('session');
    if (!session) return redirectToSignIn(c);
    if (!mayReview(session.account)) return notAllowed(c, config);
    return moderatedPhoto(c, config, session.account, c.req.param('id'));
  });

  app.get(`${PHOTOS_PATH}/:id/:file{[0-9]+\\.(?:webp|jpg)}`, async (c) => {
    const session = c.get('session');
    const photo = session && (await findPhoto(c, c.req.param('id')));
    if (!photo || !canSeePhotoFiles(session.account.trustLevel, photo.status))
      return c.text('This photo is not here.', 404, NO_STORE);
    return privateFile(c, photo);
  });

  app.post(`${PHOTOS_PATH}/:id`, (c) => decide(c, config, c.req.param('id')));
}

async function decide(c: AppCtx, config: GazetteerConfig, id: string) {
  const session = c.get('session');
  const body = await c.req.parseBody();
  const action = field(body.action);
  const sent = { action, reason: field(body.reason), version: field(body.version) };
  if (!isPhotoId(id) || !isPhotoAction(action)) return c.notFound();
  // Someone who is signed out gets back only what the form held, and nothing about the photo.
  if (!session)
    return page(
      c,
      renderUnsavedPhotoDecision(await appContext(c, config), {
        id,
        ...sent,
        action,
        errors: [
          'You’re signed out, so nothing happened. Sign in from another tab or window, then come back. Press the button once to refresh this form, then press it again.',
        ],
      }),
      401,
    );
  const { account } = session;
  if (!mayReview(account)) return notAllowed(c, config);
  const show = (status: 403 | 409 | 422 | 503, ...errors: string[]) =>
    moderatedPhoto(c, config, account, id, { ...sent, action, errors }, status);
  if (!csrfMatches(session, body.csrf))
    return show(
      403,
      'Your session changed while this page was open, so nothing happened. Try again.',
    );
  const photo = await findPhoto(c, id);
  if (!photo) return c.notFound();
  const conflict = () =>
    show(
      409,
      'Someone else reviewed or changed this photo while you had this page open. Check it again.',
    );
  if (sent.version !== String(photo.version)) return conflict();
  if (!photoActions(account.trustLevel, photo.status).includes(action))
    return notAllowed(c, config);
  const { reason, errors } = checkPhotoAction(action, sent.reason);
  if (errors.length) return show(422, ...errors);

  const deps = await createPublishDeps(c.env, config, {
    origin: config.site.origin,
    cache: edgeCache(),
  });
  const outcome = await changePhoto(deps, photo, action, {
    actorId: account.id,
    reason,
    region: requestRegion(c),
  }).catch(busy);
  if (outcome === 'busy') return show(503, BUSY);
  if (outcome.status === 'refused') return notAllowed(c, config, { withMenu: false });
  if (outcome.status === 'conflict') return conflict();
  const isReview = isReviewAction(action);
  const next = isReview ? REVIEW_PATH : moderatedPhotoPath(id);
  if ('waiting' in outcome && outcome.waiting.length)
    return page(
      c,
      renderMessage(await appContext(c, config), {
        title: 'Your decision has been saved',
        path: c.req.path,
        paragraphs: [
          action === 'hide' || action === 'delete' ? COPIES_REMAIN : UPDATES_LATER,
          html`<a href="${next}">${isReview ? 'Back to the review queue' : 'Back to this photo'}</a>`,
        ],
      }),
    );
  return c.redirect(next, 303);
}

const isReviewAction = (action: PhotoAction) => action === 'approve' || action === 'reject';

/** The page where people decide about one photo. */
async function moderatedPhoto(
  c: AppCtx,
  config: GazetteerConfig,
  account: Account,
  id: string,
  sent?: SentPhotoDecision,
  status: 200 | 403 | 409 | 422 | 503 = 200,
) {
  const photo = await findPhoto(c, id);
  if (!photo) return c.notFound();
  const level = account.trustLevel;
  // Someone who only reviews has nothing to do with a photo after the decision.
  if (!canModeratePhotos(level) && photo.status !== 'waiting')
    return sent ? page(c, await alreadyDecided(c, config), 409) : c.redirect(REVIEW_PATH, 303);
  const photos = new D1PhotoRepository(c.env.DB);
  const [changes, pages, correction, filesRemain] = await Promise.all([
    photos.changes(id),
    photos.pagesWith(id),
    photos.waitingCorrection(id),
    photo.status === 'deleted' ? hasFiles(c.env.CONTENT, id) : false,
  ]);
  const view = {
    photo,
    actions: photoActions(level, photo.status),
    changes,
    pages,
    filesRemain,
    canCorrect: photoCorrector(account, photo) !== null,
    hasCorrection: correction !== null,
    canReviewCorrection: canReviewCorrection(account, photo),
    isUploader: account.id === photo.uploaderId,
    ...(sent ? { sent } : {}),
  };
  return page(c, renderModeratedPhoto(await appContext(c, config), view), status);
}

async function alreadyDecided(c: AppCtx, config: GazetteerConfig) {
  return renderMessage(await appContext(c, config), {
    title: 'Someone else decided first',
    path: c.req.path,
    paragraphs: [
      'This photo is no longer waiting for review, so your decision didn’t change anything.',
      html`<a href="${REVIEW_PATH}">Back to the review queue</a>`,
    ],
  });
}

export async function notAllowed(
  c: AppCtx,
  config: GazetteerConfig,
  options?: { withMenu: boolean },
) {
  return page(
    c,
    renderMessage(await appContext(c, config, options), {
      title: 'Your account can’t do this',
      path: c.req.path,
      paragraphs: [
        'Trusted editors review waiting photos. Only moderators and admins can hide photos or show them again, and only admins can delete them.',
      ],
    }),
    403,
  );
}
