import type {
  Photo,
  PhotoChanges,
  PhotoCorrector,
  PhotoFormFields,
  WaitingCorrection,
} from '@local-gazetteer/core';
import {
  MAX_REASON_LENGTH,
  changedDetails,
  checkPhotoCorrection,
  photoCredit,
  photoFilePath,
  photoPath,
} from '@local-gazetteer/core';
import type { AppContext, Problem } from './app-layout.js';
import { appLayout, csrfField, errorList, fieldState, tieProblems } from './app-layout.js';
import { formatDateTime } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { icon } from './icons.js';
import { photoDifferences } from './photo-differences.js';
import {
  PHOTO_PROBLEMS,
  aboutFields,
  byOtherFields,
  correctPhotoPath,
  isShownToUploader,
  makerField,
  moderatedFile,
  moderatedPhotoPath,
  ownFile,
  ownPhotoPath,
  photoFacts,
  photoFigure,
  reviewCorrectionPath,
  thumbnail,
} from './photo-pages.js';

/** The pages where people correct the details of a photo, and review corrections (decision 0024). */

export interface CorrectPhotoView {
  photo: Photo;
  by: PhotoCorrector;
  fields: PhotoFormFields;
  /** True if someone has to approve the correction before readers see it. */
  needsReview: boolean;
  /** True if a correction by the uploader waits for review. */
  hasWaiting: boolean;
  /** What the uploader finds in a form that they didn't send yet, if a correction waits. */
  startsFrom?: 'correction' | 'photo';
  errors?: readonly string[];
  /** What the form would change, if the photo changed after the visitor opened the form. */
  changes?: PhotoChanges | undefined;
}

/** The form for a new photo without the file, filled in. */
export function renderCorrectPhoto(ctx: AppContext, view: CorrectPhotoView): string {
  const { photo, by, fields, needsReview } = view;
  const title = 'Correct the details of a photo';
  const path = correctPhotoPath(photo.id);
  const isUploader = by === 'uploader';
  const back = isUploader ? ownPhotoPath(photo.id) : moderatedPhotoPath(photo.id);
  const problems = tieProblems(view.errors ?? [], PHOTO_PROBLEMS);
  // An own photo keeps its license. For another one, the choice "own" gives it that of the site.
  const { contentLicense } = ctx.config.site;
  const license =
    photo.author !== null
      ? contentLicense
      : photo.license
        ? { name: photo.license, url: photo.licenseUrl }
        : undefined;
  const form = html`<form class="form photo-form" method="post" action="${path}">
${csrfField(ctx)}
<input type="hidden" name="version" value="${photo.version}">
${aboutFields(fields, problems, 'Pages with this photo in their text keep the description that’s written there.')}
${
  // The uploader said that it isn't their work, so a moderator has no such choice.
  !isUploader && photo.author !== null
    ? html`<fieldset>
<legend>Who made it?</legend>
${byOtherFields(fields, problems, by, { isChoice: false })}
</fieldset>`
    : makerField(ctx, fields, problems, by, license, photo.uploaderName)
}
<div class="form-actions"><button class="button-primary" type="submit">${needsReview ? 'Send this correction for review' : 'Save these details'}</button> <a href="${back}">Cancel</a></div>
</form>`;
  const body = html`<p class="breadcrumb"><a href="${back}">${isUploader ? 'Your photo' : photoCredit(photo)}</a></p>
<h1>${title}</h1>
<p>${thumbnail(photo, isUploader && isShownToUploader(photo) ? ownFile : moderatedFile)}</p>
${waitingNote(view)}${errorList(problems, form)}
${view.changes && changedDetails(photo, view.changes).length ? html`<h2>What your correction changes</h2>\n${photoDifferences(ctx, photo, view.changes)}\n` : ''}${form}`;
  return appLayout(ctx, { title, path, body });
}

function waitingNote({
  photo,
  by,
  needsReview,
  hasWaiting,
  startsFrom,
}: CorrectPhotoView): RawHtml | '' {
  if (by === 'moderator')
    return hasWaiting && photo.status === 'published'
      ? html`<p>The person who uploaded this photo sent a correction too. <a href="${reviewCorrectionPath(photo.id)}">Review their correction</a> first.</p>\n`
      : '';
  const replaces =
    startsFrom === 'correction'
      ? 'It’s filled in below, and sending this form replaces it.'
      : startsFrom === 'photo'
        ? 'The photo changed after that, and the two no longer fit together. This form has what the photo says now, and sending it replaces your correction.'
        : 'Sending this form replaces it.';
  return html`${hasWaiting ? html`<p>You already sent a correction that’s waiting for review. ${replaces}</p>\n` : ''}${needsReview ? html`<p>Someone will review your correction first. Until then, everyone sees the old details.</p>\n` : ''}`;
}

/** A correction with the photo that it is about. */
export interface CorrectionToReview {
  photo: Photo;
  correction: WaitingCorrection;
}

/** The corrections in the review queue. */
export function waitingCorrections(ctx: AppContext, items: readonly CorrectionToReview[]): RawHtml {
  return html`<ol class="review-list">${items.map(
    ({ photo, correction }) => html`<li class="review-item">
<h3><a href="${reviewCorrectionPath(photo.id)}">Correction to “${photo.description}”</a></h3>
<p>${thumbnail(photo, photoFilePath)}</p>
${correctionReview(ctx, { photo, correction })}
</li>`,
  )}</ol>`;
}

export interface ReviewCorrectionView extends CorrectionToReview {
  /** A decision that did not go through. */
  sent?: { reason: string; errors: readonly string[] };
}

/** The page where someone decides about a correction. */
export function renderReviewCorrection(ctx: AppContext, view: ReviewCorrectionView): string {
  const { photo, sent } = view;
  const title = 'Correction to a photo';
  const problems = tieProblems(sent?.errors ?? [], {
    [reasonId(photo)]: /^Your reason must be /,
  });
  const form = correctionReview(ctx, view, problems);
  const body = html`<h1>${title}</h1>
${errorList(problems, form)}
${photoFigure(photo, photoFilePath)}<p><a href="${photoPath(photo.id)}">View the public page</a></p>
<section>
<h2>What changes</h2>
${form}
</section>
<section>
<h2>What the photo says now</h2>
${photoFacts(ctx, photo)}
</section>`;
  return appLayout(ctx, { title, path: reviewCorrectionPath(photo.id), body });
}

const reasonId = ({ id }: Photo) => `c-reason-${id}`;

/** Who sent the correction, what it changes, and the form for the decision. */
function correctionReview(
  ctx: AppContext,
  { photo, correction, sent }: ReviewCorrectionView,
  problems: readonly Problem[] = [],
): RawHtml {
  const { changes, createdAt } = correction;
  // Someone else changed the photo since then, so that both together break a rule.
  const fits = checkPhotoCorrection(photo, changes).ok;
  const id = reasonId(photo);
  return html`<p class="recent-meta">${photo.uploaderName}, <time datetime="${createdAt}" data-relative>${formatDateTime(createdAt, ctx.config)}</time></p>
${changedDetails(photo, changes).length ? photoDifferences(ctx, photo, changes) : html`<p>The photo says all of this already.</p>`}
${fits ? '' : html`<p class="notice notice--warning">${icon('problem')}The photo changed after this correction was sent, and the two no longer fit together. Reject it, and correct the photo yourself if it still needs it.</p>\n`}<form class="form" method="post" action="${reviewCorrectionPath(photo.id)}">
${csrfField(ctx)}
<input type="hidden" name="version" value="${photo.version}">
<input type="hidden" name="correction" value="${correction.id}">
<div class="field">
<label for="${id}">Reason, if you reject it (optional)<span class="visually-hidden"> (${photo.description})</span></label>
<p class="hint" id="${id}-hint">The person who sent it sees the reason, and so do moderators. It stays in the log, so leave out private details.</p>
<textarea id="${id}" name="reason" rows="2" maxlength="${MAX_REASON_LENGTH}"${fieldState(problems, id, `${id}-hint`)}>
${sent?.reason ?? ''}</textarea>
</div>
<div class="form-actions form-actions--apart">${fits ? html`<button class="button-primary" type="submit" name="action" value="approve">Approve<span class="visually-hidden"> correction (${photo.description})</span></button>\n` : ''}<button type="submit" name="action" value="reject">Reject<span class="visually-hidden"> correction (${photo.description})</span></button></div>
</form>`;
}
