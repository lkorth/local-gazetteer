import type {
  PageLink,
  Photo,
  PhotoAction,
  PhotoChange,
  PhotoCorrectionStep,
  PhotoCorrector,
  PhotoDetail,
  PhotoFileAddress,
  PhotoPicture,
  PhotoFormFields,
  PhotoStep,
  WaitingCorrection,
} from '@local-gazetteer/core';
import {
  EMPTY_PHOTO_FORM,
  MAX_PHOTO_AUTHOR,
  MAX_PHOTO_BYTES,
  MAX_PHOTO_CAPTION,
  MAX_PHOTO_DESCRIPTION,
  MAX_PHOTO_LICENSE,
  MAX_PHOTO_URL,
  PHOTO_REMOVED,
  PHOTO_WIDTHS,
  checkPhotoCorrection,
  photoCredit,
  photoFilePath,
  photoFileName,
  photoLine,
  photoMaker,
  photoPath,
  routesFor,
} from '@local-gazetteer/core';
import type { AppContext, Problem } from './app-layout.js';
import {
  REASON_PROBLEMS,
  appLayout,
  csrfField,
  errorList,
  fieldState,
  reasonField,
  tieProblems,
} from './app-layout.js';
import type { RenderContext, VocabularyContext } from './context.js';
import { formatDate, formatDateTime } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { renderLayout } from './layout.js';
import { externalLink } from './links.js';
import { PHOTOS_PATH, PHOTOS_TITLE } from './moderation-menu.js';
import { ACCOUNT_PATH } from './paths.js';
import { photoDifferences, sourceLink } from './photo-differences.js';
import { photoPicture } from './photo-picture.js';
import { photoData } from './structured-data.js';
import { reportLink } from './report-link.js';

/** The pages of the photos: for readers, for the uploader and for moderators (decision 0024). */

/** The photos of the visitor. The page of each one, with its files, is below it. */
export const OWN_PHOTOS_PATH = `${ACCOUNT_PATH}/photos`;
export const NEW_PHOTO_PATH = `${OWN_PHOTOS_PATH}/new`;
export const ownPhotoPath = (id: string) => `${OWN_PHOTOS_PATH}/${id}`;
/** Where the uploader deletes a photo. */
export const deleteOwnPath = (id: string) => `${ownPhotoPath(id)}/delete`;
/** Where the uploader, a moderator or an admin corrects the details of a photo. */
export const correctPhotoPath = (id: string) => `${ownPhotoPath(id)}/correct`;
/** Where the uploader takes back a correction that waits for review. */
export const withdrawCorrectionPath = (id: string) => `${ownPhotoPath(id)}/withdraw`;
/** The page where people decide about a photo. */
export const moderatedPhotoPath = (id: string) => `${PHOTOS_PATH}/${id}`;
/** The page where people decide about a correction that waits for review. */
export const reviewCorrectionPath = (id: string) => `${moderatedPhotoPath(id)}/correction`;

/** The files of a photo that not everyone may see, at addresses that ask who you are. */
export const ownFile: PhotoFileAddress = (id, file) => `${ownPhotoPath(id)}/${photoFileName(file)}`;
export const moderatedFile: PhotoFileAddress = (id, file) =>
  `${moderatedPhotoPath(id)}/${photoFileName(file)}`;

/**
 * The photo as large as the page is wide. A press opens the largest file. That's WebP for everyone,
 * because the JPEG file has no more to show than the page has already.
 */
function largePhoto(photo: Photo, file: PhotoFileAddress): RawHtml {
  const largest = file(photo.id, { width: photo.widths.at(-1) ?? PHOTO_WIDTHS[0], format: 'webp' });
  return html`<a class="photo" href="${largest}">${photoPicture(photo, file, { alt: photo.description, sizes: '(min-width: 60rem) 54rem, 100vw' })}</a>`;
}

/** A small picture for a list. The words next to it say what it shows. */
export function thumbnail(photo: PhotoPicture, file: PhotoFileAddress): RawHtml {
  return photoPicture(photo, file, { alt: '', className: 'photo-thumbnail', isLazy: true });
}

/** What people know about a photo. A deleted one has only the record. */
export function photoFacts(ctx: RenderContext, photo: Photo, more: RawHtml | '' = ''): RawHtml {
  const { author, license, licenseUrl, sourceUrl } = photo;
  return html`<dl class="account-facts">
${photo.status === 'deleted' ? '' : html`<div><dt>What it shows</dt><dd>${photo.description}</dd></div>\n<div><dt>${author === null ? 'Photo by' : 'Made by'}</dt><dd>${photoMaker(photo)}</dd></div>\n`}${license ? html`<div><dt>License or permission</dt><dd>${licenseUrl ? externalLink(ctx, licenseUrl, license, { rel: 'license' }) : license}</dd></div>\n` : ''}${sourceUrl ? html`<div><dt>Source</dt><dd>${sourceLink(ctx, sourceUrl)}</dd></div>\n` : ''}<div><dt>Added</dt><dd><time datetime="${photo.createdAt}">${formatDate(photo.createdAt, ctx.config)}</time></dd></div>
${more}</dl>`;
}

/** The start of what someone wrote about a photo, for the title of a page. */
function shortTitle({ caption, description }: Photo): string {
  const text = caption || description;
  if (text.length <= 60) return text;
  const cut = text.slice(0, 60);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 30)).trimEnd()}…`;
}

// For readers. These pages are stored, and the same for everyone.

/** `pages` has the pages that show the photo. */
export function renderPhotoPage(
  ctx: VocabularyContext,
  photo: Photo,
  pages: readonly PageLink[],
): string {
  const report = reportLink(ctx, { kind: 'photo', target: photo.id }, 'photo');
  const body = html`<h1>${photoCredit(photo)}</h1>
${photoFigure(photo, photoFilePath)}${photoFacts(ctx, photo)}
${pages.length ? html`<section>\n<h2>Pages with this photo</h2>\n${pageList(ctx, pages)}\n</section>\n` : ''}<p class="hint"><a href="${correctPhotoPath(photo.id)}">Correct the details</a></p>
${report && html`<p class="hint">${report}</p>\n`}<p class="hint"><a href="${moderatedPhotoPath(photo.id)}">Moderate this photo</a></p>`;
  return renderLayout(ctx, {
    title: `Photo: ${shortTitle(photo)}`,
    description: photo.description,
    path: photoPath(photo.id),
    body,
    ...(photo.status === 'published'
      ? { mainPhoto: photo, structuredData: photoData(ctx, photo) }
      : {}),
  });
}

function pageList({ config }: RenderContext, pages: readonly PageLink[]): RawHtml {
  const routes = routesFor(config);
  return html`<ul>${pages.map(({ slug, title }) => html`<li><a href="${routes.pagePath(slug)}">${title}</a></li>`)}</ul>`;
}

/** Says nothing about the photo or who removed it, because that is nobody's business. */
export function renderRemovedPhoto(ctx: VocabularyContext, id: string): string {
  const title = PHOTO_REMOVED;
  const body = html`<h1>${title}</h1>
<p>This site doesn’t show it anymore.</p>`;
  return renderLayout(ctx, { title, path: photoPath(id), body, noindex: true });
}

// For the uploader

export interface PhotoFormView {
  /** False if this site takes no photos. */
  isOn: boolean;
  /** What someone typed, after a problem. */
  fields?: PhotoFormFields;
  errors?: readonly string[];
}

/** The fields that each problem is about. The words come from the checks in core and the route. */
export const PHOTO_PROBLEMS = {
  'p-description': /^Describe the photo |^The description must be /,
  'p-caption': /^The caption must be /,
  // The link leads to the first button, and the whole set names the problem.
  'p-own': /^Say who made the photo\.$|^Only the person who uploaded the photo can say /,
  'p-maker': /^Say who made the photo\.$|^Only the person who uploaded the photo can say /,
  'p-author': /^Enter the maker’s name\.$|^The maker’s name must be /,
  'p-license': /^Name the photo’s license|^The license or permission must be /,
  'p-source': / web address of the original[ ,]/,
  'p-photo':
    /^Choose a photo\.$|^The photo (?:is|has) |^This site can’t use |^Your browser didn’t say how large /,
};

const TITLE = 'Add a photo';

/** What the photo shows, and its caption. `more` goes on with the hint for the first one. */
export function aboutFields(
  fields: PhotoFormFields,
  problems: readonly Problem[],
  more = '',
): RawHtml {
  return html`<div class="field">
<label for="p-description">What does the photo show?</label>
<p class="hint" id="p-description-hint">For people who can’t see it, for example “A red brick library with a clock above the door”.${more ? ` ${more}` : ''}</p>
<textarea id="p-description" name="description" rows="2" required maxlength="${MAX_PHOTO_DESCRIPTION}"${fieldState(problems, 'p-description', 'p-description-hint')}>
${fields.description}</textarea>
</div>
<div class="field">
<label for="p-caption">Caption (optional)</label>
<p class="hint" id="p-caption-hint">Shown below the photo, for example when it was taken.</p>
<input id="p-caption" name="caption" maxlength="${MAX_PHOTO_CAPTION}"${fieldState(problems, 'p-caption', 'p-caption-hint')} value="${fields.caption}">
</div>`;
}

/**
 * The choice between an own photo and one by someone else, with the fields for the second one. A
 * moderator reads it about the uploader. `license` is what an own photo has.
 */
export function makerField(
  ctx: AppContext,
  fields: PhotoFormFields,
  problems: readonly Problem[],
  by: PhotoCorrector,
  license: { name: string; url: string | null } | undefined,
  uploaderName = '',
): RawHtml {
  const radio = (id: string, value: string, label: RawHtml) =>
    html`<label class="check"><input type="radio" id="${id}" name="maker" value="${value}" required${fields.maker === value ? html` checked` : ''}> <span>${label}</span></label>`;
  const who = by === 'uploader' ? 'I' : uploaderName;
  return html`<fieldset id="p-maker" role="radiogroup"${fieldState(problems, 'p-maker')}>
<legend>Who made it?</legend>
${radio('p-own', 'own', license ? html`${who} took this photo, and anyone may use it under ${license.url ? externalLink(ctx, license.url, license.name) : license.name}` : html`${who} took this photo, and this site may show it`)}
${radio('p-other', 'other', html`Someone else made it`)}
${byOtherFields(fields, problems, by, { isChoice: true })}
</fieldset>`;
}

/**
 * About a photo that someone else made. The field for the original has no `type="url"`: after the
 * choice of an own photo it's hidden, and a browser refuses to send a form with a problem in a field
 * that it can't show.
 */
export function byOtherFields(
  fields: PhotoFormFields,
  problems: readonly Problem[],
  by: PhotoCorrector,
  /** True below the choice between an own photo and one by someone else. */
  { isChoice }: { isChoice: boolean },
): RawHtml {
  return html`<div class="photo-maker">
<div class="field">
<label for="p-author">Maker’s name</label>
<p class="hint" id="p-author-hint">The photographer, artist or company.${isChoice ? ' Only if someone else made it.' : ''}</p>
<input id="p-author" name="author" maxlength="${MAX_PHOTO_AUTHOR}" autocomplete="off"${fieldState(problems, 'p-author', 'p-author-hint')} value="${fields.author}">
</div>
<div class="field">
<label for="p-license">License or permission</label>
<p class="hint" id="p-license-hint">The license that lets this site show it, or who gave ${by === 'uploader' ? 'you ' : ''}permission.</p>
<input id="p-license" name="license" maxlength="${MAX_PHOTO_LICENSE}" autocomplete="off"${fieldState(problems, 'p-license', 'p-license-hint')} value="${fields.license}">
</div>
<div class="field">
<label for="p-source">Where is the original? (optional)</label>
<p class="hint" id="p-source-hint">The web address of the page that has it, for example in a library’s online collection.</p>
<input id="p-source" name="sourceUrl" inputmode="url" maxlength="${MAX_PHOTO_URL}" autocomplete="off" autocapitalize="none" spellcheck="false"${fieldState(problems, 'p-source', 'p-source-hint')} value="${fields.sourceUrl}">
</div>
</div>`;
}

/**
 * The file is the last field, because the server reads the others before it (photo-form.ts in
 * server).
 */
export function renderPhotoForm(ctx: AppContext, view: PhotoFormView): string {
  if (!view.isOn)
    return appLayout(ctx, {
      title: TITLE,
      path: NEW_PHOTO_PATH,
      body: html`${breadcrumb()}
<h1>${TITLE}</h1>
<p>This site doesn’t accept photo uploads.</p>`,
    });
  const fields = view.fields ?? EMPTY_PHOTO_FORM;
  const problems = tieProblems(view.errors ?? [], PHOTO_PROBLEMS);
  const form = html`<form class="form photo-form" method="post" action="${NEW_PHOTO_PATH}" enctype="multipart/form-data">
${csrfField(ctx)}
${aboutFields(fields, problems)}
${makerField(ctx, fields, problems, 'uploader', ctx.config.site.contentLicense)}
<div class="field">
<label for="p-photo">The photo</label>
<p class="hint" id="p-photo-hint">${view.fields ? html`<span data-choose-again><strong>Choose the photo again.</strong> Your browser doesn’t keep the file you picked. </span>` : ''}A JPEG, PNG or WebP file of at most ${MAX_PHOTO_BYTES / 1_000_000} MB. The site removes the location and time that a phone stores in it.</p>
<input id="p-photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp" required${fieldState(problems, 'p-photo', 'p-photo-hint')}>
</div>
<div class="form-actions"><button class="button-primary" type="submit">Upload photo</button> <a href="${OWN_PHOTOS_PATH}">Cancel</a></div>
</form>`;
  // The script of the editor shows this part in the editor, also after a problem.
  const body = html`${breadcrumb()}
<h1>${TITLE}</h1>
<div data-photo-parts>
<p>Don’t upload photos of children or private homes without permission.</p>
${errorList(problems, form)}
${form}
</div>`;
  return appLayout(ctx, { title: TITLE, path: NEW_PHOTO_PATH, body });
}

export interface PhotoListView {
  /** One page of the photos, newest first. */
  photos: readonly Photo[];
  page: number;
  hasNext: boolean;
}

export function renderOwnPhotos(ctx: AppContext, view: PhotoListView): string {
  const title = 'Your photos';
  const body = html`${breadcrumb()}
<h1>${title}${pageNumber(view)}</h1>
<p><a href="${NEW_PHOTO_PATH}">${TITLE}</a></p>
${ownPhotoList(ctx, view.photos)}
${pageLinks(OWN_PHOTOS_PATH, view)}`;
  return appLayout(ctx, { title, path: OWN_PHOTOS_PATH, body });
}

/** The photos of the visitor with their state. The account page shows the latest ones. */
export function ownPhotoList(ctx: AppContext, photos: readonly Photo[]): RawHtml {
  return photoList(ctx, photos, {
    href: ownPhotoPath,
    file: ownFile,
    hasFile: isShownToUploader,
    empty: 'You have no photos yet.',
  });
}

export const isShownToUploader = ({ status }: Photo) =>
  status === 'waiting' || status === 'published';

/** What became of a photo, for the person who sent it. */
function statusForUploader(photo: Photo): RawHtml {
  switch (photo.status) {
    case 'waiting':
      return html`This photo is waiting for review. Until then, only you and reviewers can see it.`;
    case 'published':
      return html`Everyone can see this photo on <a href="${photoPath(photo.id)}">its public page</a>.`;
    case 'rejected':
      return html`A reviewer decided not to publish this photo.`;
    case 'hidden':
      return html`A moderator took this photo off the site.`;
    case 'deleted':
      return photo.deletedBy === 'uploader'
        ? html`You deleted this photo. Nobody can bring it back.`
        : html`An admin deleted this photo. Nobody can bring it back.`;
  }
}

const FILES_REMAIN = html`<p>Some of its files are still stored. The site removes them automatically, usually within two hours.</p>\n`;

export interface OwnPhotoView {
  /** True if the photo is deleted, and the site has not removed all of its files yet. */
  filesRemain: boolean;
  /** True if the visitor can correct the details of the photo in this state. */
  canCorrect?: boolean;
  /** Their correction that waits for review. */
  correction?: WaitingCorrection | null;
  /** What became of their last correction, if someone rejected it. */
  rejection?: { reason: string; at: string } | null;
  errors?: readonly string[];
}

/** A photo as its uploader sees it, for example right after the upload. */
export function renderOwnPhoto(ctx: AppContext, photo: Photo, view: OwnPhotoView): string {
  const { filesRemain, canCorrect = false } = view;
  const title = 'Your photo';
  const ownCorrection = correctionForUploader(ctx, photo, view);
  const body = html`<p class="breadcrumb"><a href="${OWN_PHOTOS_PATH}">Your photos</a></p>
<h1>${title}</h1>
${errorList(tieProblems(view.errors ?? [], {}), html`${ownCorrection}`)}
<p>${statusBadge(photo, 'uploader')}</p>
<p>${statusForUploader(photo)}</p>
${filesRemain ? FILES_REMAIN : ''}${isShownToUploader(photo) ? html`${photoFigure(photo, ownFile)}<p>${photoLineField(photo)}</p>\n` : ''}${photoFacts(ctx, photo)}
${canCorrect ? html`<p><a href="${correctPhotoPath(photo.id)}">Correct the details</a></p>\n` : ''}${ownCorrection}${photo.status === 'deleted' ? '' : html`<p><a class="button button-secondary" href="${deleteOwnPath(photo.id)}">Delete this photo</a></p>\n`}<p><a href="${NEW_PHOTO_PATH}">Add another photo</a></p>`;
  return appLayout(ctx, { title, path: ownPhotoPath(photo.id), body });
}

/** The correction that waits, or why the last one didn't make it. */
function correctionForUploader(
  ctx: AppContext,
  photo: Photo,
  { correction, rejection }: OwnPhotoView,
): RawHtml | '' {
  if (photo.status === 'deleted') return '';
  if (correction) {
    const now =
      photo.status !== 'published'
        ? 'Nobody can approve it while the photo is off the site.'
        : checkPhotoCorrection(photo, correction.changes).ok
          ? 'Until someone approves it, everyone sees the old details.'
          : 'The photo changed after you sent it, and the two no longer fit together, so nobody can approve it. Correct the details again, or withdraw this correction.';
    return html`<section>
<h2>Your correction is waiting for review</h2>
<p>${now}</p>
${photoDifferences(ctx, photo, correction.changes)}
<form class="form-actions" method="post" action="${withdrawCorrectionPath(photo.id)}">
${csrfField(ctx)}
<input type="hidden" name="correction" value="${correction.id}">
<button type="submit">Withdraw this correction</button>
</form>
</section>
`;
  }
  if (!rejection) return '';
  return html`<section>
<h2>Your last correction was rejected</h2>
<p>${rejection.reason ? 'The reviewer gave this reason:' : 'A reviewer decided to keep the details as they are.'}</p>
${rejection.reason ? html`<p>${rejection.reason}</p>\n` : ''}</section>
`;
}

/**
 * The line that shows the photo in a page, to copy. The script of the editor reads it from the
 * answer to an upload.
 */
export function photoLineField(photo: Photo): RawHtml {
  const isWaiting = photo.status === 'waiting';
  return html`<label for="photo-line">To show this photo on a page, paste this line into the page’s text:</label>
<input id="photo-line" readonly data-photo-line="${photo.status}"${isWaiting ? html` aria-describedby="photo-line-hint"` : ''} value="${photoLine(photo)}">${isWaiting ? html`\n<span class="hint" id="photo-line-hint">You can paste it now. Readers will see the photo there once it’s approved.</span>` : ''}`;
}

/** Asks the uploader once more, because nobody can bring the photo back. */
export function renderDeleteOwnPhoto(
  ctx: AppContext,
  photo: Photo,
  /** The pages that name the photo in their text. */
  pages: readonly PageLink[],
  errors: readonly string[] = [],
): string {
  const title = 'Delete this photo?';
  const problems = tieProblems(errors, {});
  const form = html`<form class="form-actions" method="post" action="${deleteOwnPath(photo.id)}">
${csrfField(ctx)}
<input type="hidden" name="version" value="${photo.version}">
<button class="button-primary" type="submit">Delete this photo</button> <a href="${ownPhotoPath(photo.id)}">Keep this photo</a>
</form>`;
  const body = html`<p class="breadcrumb"><a href="${ownPhotoPath(photo.id)}">Your photo</a></p>
<h1>${title}</h1>
${errorList(problems, form)}
${isShownToUploader(photo) ? html`<p>${thumbnail(photo, ownFile)}</p>\n` : ''}<p>${photo.description}</p>
${usedOn(ctx, photo, pages)}<p>The site deletes every file of the photo, along with the description, caption, names and web address that you added. Nobody can bring them back, not even the people who run this site.</p>
<p>If the photo is in the text of a page, the description there stays in the page’s old versions, because the site keeps every version. ${photo.publishedAt === null ? '' : 'The photo’s own page stays and says that it was removed. '}The site keeps a record that you uploaded and deleted a photo, with the times and what moderators decided about it.</p>
${form}`;
  return appLayout(ctx, { title, path: deleteOwnPath(photo.id), body });
}

/** What a removal does to the pages with the photo. Empty without any. */
function usedOn(
  ctx: RenderContext,
  { publishedAt }: Photo,
  pages: readonly PageLink[],
): RawHtml | '' {
  if (!pages.length) return '';
  const words =
    publishedAt === null
      ? 'These pages have the photo in their text, but readers don’t see it there:'
      : `These pages show the photo. They then say “${PHOTO_REMOVED}” in its place, until someone removes it from the page:`;
  return html`<p>${words}</p>\n${pageList(ctx, pages)}\n`;
}

// For moderators

export function renderModeratedPhotos(ctx: AppContext, view: PhotoListView): string {
  const body = html`<h1>${PHOTOS_TITLE}${pageNumber(view)}</h1>
<p>Every uploaded photo, newest first. Open one to hide it or show it again.</p>
${photoList(ctx, view.photos, {
  href: moderatedPhotoPath,
  file: moderatedFile,
  hasFile: ({ status }) => status !== 'deleted',
  empty: 'There are no photos yet.',
  isForModerators: true,
})}
${pageLinks(PHOTOS_PATH, view)}`;
  return appLayout(ctx, { title: PHOTOS_TITLE, path: PHOTOS_PATH, body });
}

/** The photos in the review queue. */
export function waitingPhotos(ctx: AppContext, photos: readonly Photo[]): RawHtml {
  return html`<ol class="review-list">${photos.map(
    (photo) => html`<li class="review-item">
<h3><a href="${moderatedPhotoPath(photo.id)}">${photo.description}</a></h3>
<p class="recent-meta">${uploaded(ctx, photo)}</p>
<p>${thumbnail(photo, moderatedFile)}</p>
${photo.caption ? html`<p>Caption: ${photo.caption}</p>\n` : ''}<p>${photo.author === null ? 'Photo by the uploader' : photoCredit(photo)}${photo.license ? `. License or permission: ${photo.license}` : ''}</p>
${photo.sourceUrl ? html`<p>Source: ${sourceLink(ctx, photo.sourceUrl)}</p>\n` : ''}${reviewForm(ctx, photo)}
</li>`,
  )}</ol>`;
}

function reviewForm(ctx: AppContext, photo: Photo): RawHtml {
  return html`<form class="form-actions form-actions--apart" method="post" action="${moderatedPhotoPath(photo.id)}">
${csrfField(ctx)}
<input type="hidden" name="version" value="${photo.version}">
<button class="button-primary" type="submit" name="action" value="approve" aria-label="Approve photo: ${photo.description}">Approve</button>
<button type="submit" name="action" value="reject" aria-label="Reject photo: ${photo.description}">Reject</button>
</form>`;
}

/** A decision that did not go through, shown again. */
export interface SentPhotoDecision {
  action: PhotoAction;
  reason: string;
  errors: readonly string[];
}

export interface ModeratedPhotoView {
  photo: Photo;
  /** What the visitor may do with the photo now. */
  actions: readonly PhotoAction[];
  /** The pages that name the photo in their text. */
  pages: readonly PageLink[];
  /** What happened so far, newest first. */
  changes: readonly PhotoChange[];
  /** True if the photo is deleted, and the site has not removed all of its files yet. */
  filesRemain: boolean;
  /** True if the visitor can correct the details. */
  canCorrect?: boolean;
  /** True if a correction by the uploader waits for review. */
  hasCorrection?: boolean;
  /** True if the visitor can decide about it now. */
  canReviewCorrection?: boolean;
  /** True if the visitor uploaded the photo, so the correction is theirs. */
  isUploader?: boolean;
  sent?: SentPhotoDecision;
}

const STATUS_FOR_MODERATORS: Record<Photo['status'], string> = {
  waiting: 'This photo is waiting for review. Readers can’t see it.',
  published: 'Everyone can see this photo.',
  rejected: 'This photo was rejected. Readers never saw it.',
  hidden: 'This photo is hidden. Its page says that it was removed.',
  deleted: 'This photo is deleted for good, and nobody can bring it back.',
};

export function renderModeratedPhoto(ctx: AppContext, view: ModeratedPhotoView): string {
  const { photo, actions, changes, sent } = view;
  const title = photo.status === 'deleted' ? DELETED : photoCredit(photo);
  const problems = tieProblems(sent?.errors ?? [], {
    [`p-reason-${sent?.action ?? ''}`]: REASON_PROBLEMS,
  });
  const forms = html`${actions.includes('approve') ? reviewForm(ctx, photo) : ''}
${REASONED.filter((action) => actions.includes(action)).map((action) =>
  decisionForm(ctx, {
    id: photo.id,
    action,
    version: String(photo.version),
    reason: sent?.action === action ? sent.reason : '',
    problems,
  }),
)}`;
  const body = html`<h1>${title}</h1>
<p>${statusBadge(photo, 'moderator')}</p>
${errorList(problems, forms)}
<p>${STATUS_FOR_MODERATORS[photo.status]}${photo.publishedAt === null ? '' : html` <a href="${photoPath(photo.id)}">View the public page</a>`}</p>
${view.filesRemain ? FILES_REMAIN : ''}${photo.status === 'deleted' ? '' : photoFigure(photo, moderatedFile)}${photoFacts(ctx, photo, html`<div><dt>Uploaded by</dt><dd>${photo.uploaderName}</dd></div>\n`)}
${view.canCorrect ? html`<p><a href="${correctPhotoPath(photo.id)}">Correct the details</a></p>\n` : ''}${correctionForModerators(view)}${pagesForModerators(ctx, view)}${forms}
<section>
<h2>Past changes</h2>
${
  changes.length
    ? html`<ol class="recent-list">${changes.map((c) => html`<li><p>${c.actorName} ${whatChanged(c)}.</p>${c.reason ? html`<p>${c.reason}</p>` : ''} <span class="recent-meta"><time datetime="${c.at}" data-relative>${formatDateTime(c.at, ctx.config)}</time></span></li>`)}</ol>`
    : html`<p class="empty">No changes yet.</p>`
}
</section>`;
  return appLayout(ctx, { title, path: moderatedPhotoPath(photo.id), body });
}

function correctionForModerators(view: ModeratedPhotoView): RawHtml | '' {
  const { photo } = view;
  if (!view.hasCorrection) return '';
  if (view.canReviewCorrection)
    return html`<p>A correction by ${photo.uploaderName} is waiting for review. <a href="${reviewCorrectionPath(photo.id)}">Review this correction</a></p>\n`;
  if (!view.isUploader)
    return html`<p>A correction by ${photo.uploaderName} is waiting too. You can review it once the photo is back on the site.</p>\n`;
  return photo.status === 'published'
    ? html`<p>Your own correction is waiting for someone else’s review.</p>\n`
    : html`<p>Your own correction is waiting too. Someone else can review it once the photo is back on the site.</p>\n`;
}

/** The pages with the photo, above the decisions, because some of these change the pages. */
function pagesForModerators(ctx: AppContext, { photo, pages }: ModeratedPhotoView): RawHtml | '' {
  if (!pages.length) return '';
  const isGone = photo.status === 'hidden' || (photo.status === 'deleted' && photo.publishedAt);
  return html`<section>
<h2>Pages with this photo</h2>
${
  isGone
    ? html`<p>These pages say “${PHOTO_REMOVED}” in its place. Edit them to remove the photo.</p>\n${pageList(ctx, pages)}\n`
    : photo.status === 'deleted' || photo.status === 'rejected'
      ? html`<p>Readers don’t see the photo on these pages. Edit them to remove it.</p>\n${pageList(ctx, pages)}\n`
      : usedOn(ctx, photo, pages)
}</section>
`;
}

const DONE: Record<PhotoStep, string> = {
  approve: 'approved the photo',
  reject: 'rejected the photo',
  hide: 'hid the photo',
  show: 'showed the photo',
  delete: 'deleted the photo',
  'delete-own': 'deleted their own photo',
};

const DETAILS: Record<PhotoDetail, string> = {
  description: 'description',
  caption: 'caption',
  author: 'maker',
  license: 'license or permission',
  licenseUrl: 'web address of the license',
  sourceUrl: 'web address of the original',
};

const CORRECTED: Record<PhotoCorrectionStep, (proposer: string) => string> = {
  correct: () => 'corrected the photo’s details',
  'propose-correction': () => 'sent a correction for review',
  'withdraw-correction': () => 'withdrew their correction',
  'approve-correction': (proposer) => `approved a correction by ${proposer}`,
  'reject-correction': (proposer) => `rejected a correction by ${proposer}`,
};

function whatChanged(change: PhotoChange): string {
  if (!('fields' in change)) return DONE[change.action];
  const names = change.fields.map((name) => DETAILS[name]).join(', ');
  const words = CORRECTED[change.action](change.proposerName ?? 'the uploader');
  return names ? `${words}: ${names}` : words;
}

/** The decisions that need a reason, each with a form of its own. */
const REASONED = ['hide', 'show', 'delete'] as const satisfies readonly PhotoAction[];

const DECISIONS: Record<PhotoAction, { title: string; about: string }> = {
  approve: { title: 'Approve this photo', about: 'Everyone will be able to see it.' },
  reject: { title: 'Reject this photo', about: 'Readers will never see it.' },
  hide: {
    title: 'Hide this photo',
    about: 'Readers won’t be able to see it anymore. A moderator can show it again.',
  },
  show: { title: 'Show this photo', about: 'Everyone will be able to see it.' },
  delete: {
    title: 'Delete this photo for good',
    about:
      'The site deletes every file of it, including the original. Nobody can bring it back. A description in the text of a page stays in that page’s old versions. The log keeps who uploaded it and who deleted it.',
  },
};

function decisionForm(
  ctx: AppContext,
  form: {
    id: string;
    action: PhotoAction;
    version: string;
    reason: string;
    problems: readonly Problem[];
  },
): RawHtml {
  const { action } = form;
  const { title, about } = DECISIONS[action];
  const isReview = action === 'approve' || action === 'reject';
  return html`<section>
<h2>${title}</h2>
<p>${about}</p>
<form class="form" method="post" action="${moderatedPhotoPath(form.id)}">
${csrfField(ctx)}
<input type="hidden" name="version" value="${form.version}">
<input type="hidden" name="action" value="${action}">
${isReview ? '' : reasonField(`p-reason-${action}`, form.reason, form.problems, 'moderators')}
<div class="form-actions"><button class="button-primary" type="submit">${title}</button></div>
</form>
</section>
`;
}

/** For someone who is signed out: the decision they sent, with nothing about the photo. */
export function renderUnsavedPhotoDecision(
  ctx: AppContext,
  view: SentPhotoDecision & { id: string; version: string },
): string {
  const title = 'Your decision wasn’t saved';
  const problems = tieProblems(view.errors, {});
  const form = decisionForm(ctx, { ...view, problems });
  const body = html`<h1>${title}</h1>
${errorList(problems, form)}
${form}`;
  return appLayout(ctx, { title, path: moderatedPhotoPath(view.id), body });
}

// Shared parts

const STATUS_WORDS: Record<Photo['status'], string> = {
  waiting: 'Waiting for review',
  published: 'Published',
  rejected: 'Rejected',
  hidden: 'Hidden',
  deleted: 'Deleted',
};

/** In place of what someone wrote about the photo. */
const DELETED = 'A deleted photo';

/** The state in a few words. For a deleted photo they say who did it, and `reader` is who asks. */
function statusBadge({ status, deletedBy }: Photo, reader: 'uploader' | 'moderator'): RawHtml {
  const byUploader = reader === 'uploader' ? 'Deleted by you' : 'Deleted by the uploader';
  const words =
    deletedBy === null
      ? STATUS_WORDS[status]
      : deletedBy === 'uploader'
        ? byUploader
        : 'Deleted by an admin';
  return html`<span class="badge badge--${status}">${words}</span>`;
}

export function photoFigure(photo: Photo, file: PhotoFileAddress): RawHtml {
  return html`<figure class="photo-figure">
${largePhoto(photo, file)}
${photo.caption ? html`<figcaption>${photo.caption}</figcaption>\n` : ''}</figure>
`;
}

const uploaded = (ctx: AppContext, photo: Photo) =>
  html`${photo.uploaderName}, <time datetime="${photo.createdAt}" data-relative>${formatDateTime(photo.createdAt, ctx.config)}</time>`;

function photoList(
  ctx: AppContext,
  photos: readonly Photo[],
  list: {
    href: (id: string) => string;
    file: PhotoFileAddress;
    /** True if the visitor may see the picture. */
    hasFile: (photo: Photo) => boolean;
    empty: string;
    isForModerators?: boolean;
  },
): RawHtml {
  if (!photos.length) return html`<p class="empty">${list.empty}</p>`;
  return html`<ol class="photo-list">${photos.map(
    (photo) => html`<li>
<div class="photo-list-picture">${list.hasFile(photo) ? thumbnail(photo, list.file) : ''}</div>
<div>
<p><a href="${list.href(photo.id)}">${photo.description || DELETED}</a></p>
<p>${statusBadge(photo, list.isForModerators ? 'moderator' : 'uploader')}</p>
<p class="recent-meta">${list.isForModerators ? uploaded(ctx, photo) : html`<time datetime="${photo.createdAt}" data-relative>${formatDateTime(photo.createdAt, ctx.config)}</time>`}</p>
</div>
</li>`,
  )}</ol>`;
}

const pageNumber = ({ page }: PhotoListView) => (page > 1 ? `, page ${page}` : '');

function pageLinks(path: string, { page, hasNext }: PhotoListView): RawHtml | '' {
  if (page === 1 && !hasNext) return '';
  const to = (n: number) => (n > 1 ? `${path}?page=${n}` : path);
  return html`<p class="editor-links">${page > 1 ? html`<a href="${to(page - 1)}">Newer photos</a> ` : ''}${hasNext ? html`<a href="${to(page + 1)}">Older photos</a>` : ''}</p>`;
}

function breadcrumb(): RawHtml {
  return html`<p class="breadcrumb"><a href="${ACCOUNT_PATH}">Your account</a></p>`;
}
