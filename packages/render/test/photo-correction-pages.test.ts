import { photoFormOf } from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import type { AppContext, CorrectPhotoView, OwnPhotoView } from '../src/index.js';
import {
  renderCorrectPhoto,
  renderModeratedPhoto,
  renderOwnPhoto,
  renderReviewCorrection,
  renderReviewQueue,
} from '../src/index.js';
import { ctx as readingCtx, photo } from './fixtures.js';

const ctx: AppContext = {
  ...readingCtx,
  account: { displayName: 'Dot', canReview: true },
  csrfToken: 'token-1',
};
const byOther = {
  ...photo,
  author: 'Ann <Lee>',
  license: 'She said yes',
  licenseUrl: null,
  sourceUrl: 'https://maps.example/4',
};
const correction = {
  id: 'c'.repeat(32),
  changes: { caption: '', sourceUrl: 'https://other.example/4?a=<b>' },
  createdAt: '2026-03-17T01:00:00.000Z',
};
const correct = (view: Partial<CorrectPhotoView> = {}) => {
  const about = view.photo ?? photo;
  return renderCorrectPhoto(ctx, {
    photo: about,
    by: 'uploader',
    fields: photoFormOf(about),
    needsReview: false,
    hasWaiting: false,
    ...view,
  });
};

describe('the form for a correction', () => {
  it('has the details of the photo, the version and no field for a file', () => {
    const out = correct({ photo: byOther });
    expect(out).toContain(`action="/account/photos/${photo.id}/correct"`);
    expect(out).toContain(`name="version" value="${photo.version}"`);
    expect(out).toContain('A &lt;red&gt; brick library</textarea>');
    for (const value of ['In the spring of 2025', 'Ann &lt;Lee&gt;', 'She said yes'])
      expect(out).toContain(`value="${value}"`);
    expect(out).toContain('value="https://maps.example/4"');
    expect(out).toContain('value="other" required checked');
    expect(out).not.toContain('type="file"');
    expect(out).not.toContain('Upload photo');
  });

  it('asks the uploader about themselves, and a moderator about the uploader', () => {
    expect(correct()).toContain('I took this photo, and anyone may use it under <a');
    const moderator = correct({ by: 'moderator' });
    expect(moderator).toContain('Dot took this photo, and anyone may use it under <a');
    expect(moderator).not.toContain('I took this photo');
    expect(moderator).not.toContain('gave you permission');
    expect(moderator).toContain('Only if someone else made it.');
    expect(moderator).toContain(`<a href="/admin/photos/${photo.id}">Cancel</a>`);
  });

  it('gives a moderator no choice if the uploader said that someone else made it', () => {
    const out = correct({ photo: byOther, by: 'moderator' });
    expect(out).not.toContain('name="maker"');
    expect(out).toContain('name="author"');
    expect(out).not.toContain('Only if someone else made it.');
    expect(correct({ photo: byOther })).toContain('I took this photo');
  });

  it('names the license that the own photo has, and not the one of the site now', () => {
    const old = correct({ photo: { ...photo, license: 'CC <1>', licenseUrl: null } });
    expect(old).toContain('anyone may use it under CC &lt;1&gt;');
    expect(correct({ photo: { ...photo, license: null, licenseUrl: null } })).toContain(
      'I took this photo, and this site may show it',
    );
  });

  it('says what happens to the correction', () => {
    expect(correct()).toContain('>Save these details</button>');
    expect(correct()).not.toContain('Someone will review');
    const waits = correct({ needsReview: true, hasWaiting: true });
    expect(waits).toContain('>Send this correction for review</button>');
    expect(waits).toContain('Until then, everyone sees the old details.');
    expect(waits).toContain('Sending this form replaces it.');
    expect(waits).not.toContain('filled in below');
    const filledIn = correct({ needsReview: true, hasWaiting: true, startsFrom: 'correction' });
    expect(filledIn).toContain('It’s filled in below, and sending this form replaces it.');
    const outdated = correct({ needsReview: true, hasWaiting: true, startsFrom: 'photo' });
    expect(outdated).toContain('no longer fit together');
    expect(outdated).not.toContain('filled in below');
    const moderator = correct({ by: 'moderator', hasWaiting: true });
    expect(moderator).toContain(`href="/admin/photos/${photo.id}/correction"`);
  });

  it('shows what it would change after the photo changed', () => {
    const out = correct({ changes: { caption: 'In <May>' }, errors: ['Look again.'] });
    expect(out).toContain('What your correction changes');
    expect(out).toContain('New: In &lt;May&gt;</dd>');
    expect(correct({ changes: {} })).not.toContain('What your correction changes');
  });
});

describe('a correction that waits', () => {
  it('is in the queue with the old and the new value, and names the host of a source', () => {
    const out = renderReviewQueue(ctx, [], [], [], [], [{ photo: byOther, correction }]);
    expect(out).toContain('<h2>Photo corrections</h2>');
    expect(out).toContain('Now: In the spring of 2025</dd>');
    expect(out).toContain('New: Nothing</dd>');
    expect(out).toContain('View the original on maps.example<');
    expect(out).toContain('View the original on other.example<');
    expect(out).toContain('href="https://other.example/4?a=&lt;b&gt;" rel="nofollow ugc noopener"');
    expect(out).not.toContain('<dt>What it shows</dt>');
    expect(out).toContain(
      '>Approve<span class="visually-hidden"> correction (A &lt;red&gt; brick library)</span>',
    );
    // The picture is public, and not everyone who reviews may see the other addresses of it.
    expect(out).toContain(`src="/media/${photo.id}-`);
    expect(out).not.toContain('Nothing is waiting');
  });

  it('can only be rejected if it no longer fits the photo', () => {
    const page = (changes: object) =>
      renderReviewCorrection(ctx, { photo, correction: { ...correction, changes } });
    const wrong = page({ sourceUrl: 'https://maps.example/4' });
    expect(wrong).toContain('no longer fit together');
    expect(wrong).not.toContain('value="approve"');
    expect(wrong).toContain('value="reject"');
    expect(page({ caption: photo.caption })).toContain('The photo says all of this already.');
    expect(page({ author: 'Ann', license: 'Yes', licenseUrl: null, sourceUrl: null })).toContain(
      'Now: Dot, who uploaded it</dd>',
    );
  });

  it('is on the page of the uploader, who can withdraw it, until someone decided', () => {
    const own = (view: Partial<OwnPhotoView>, status: 'published' | 'hidden' = 'published') =>
      renderOwnPhoto(ctx, { ...byOther, status }, { filesRemain: false, ...view });
    const waits = own({ correction, canCorrect: true });
    expect(waits).toContain('Your correction is waiting for review');
    expect(waits).toContain('View the original on other.example<');
    expect(waits).toContain(`action="/account/photos/${photo.id}/withdraw"`);
    expect(waits).toContain(`name="correction" value="${correction.id}"`);
    expect(waits).toContain('>Correct the details</a>');
    expect(own({ correction }, 'hidden')).toContain('Nobody can approve it');
    expect(own({ correction })).not.toContain('>Correct the details</a>');
    expect(waits).not.toContain('no longer fit together');
    const outdated = { ...correction, changes: { author: null } };
    expect(own({ correction: outdated })).toContain('no longer fit together');
    expect(own({ correction: outdated })).toContain('>Withdraw this correction</button>');
    const rejected = own({ rejection: { reason: 'Not <her>', at: photo.createdAt } });
    expect(rejected).toContain('Your last correction was rejected');
    expect(rejected).toContain('<p>Not &lt;her&gt;</p>');
    expect(own({ rejection: { reason: '', at: photo.createdAt } })).not.toContain('this reason');
    expect(own({})).not.toContain('correction');
  });

  it('is announced on the page for moderators', () => {
    const page = (view: object) =>
      renderModeratedPhoto(ctx, {
        photo,
        actions: [],
        pages: [],
        changes: [],
        filesRemain: false,
        canCorrect: true,
        ...view,
      });
    const path = `/admin/photos/${photo.id}/correction`;
    expect(page({ hasCorrection: true, canReviewCorrection: true })).toContain(`href="${path}"`);
    expect(page({ hasCorrection: true, isUploader: true })).toContain(
      'Your own correction is waiting for someone else’s review.',
    );
    const hidden = page({ hasCorrection: true, photo: { ...photo, status: 'hidden' } });
    expect(hidden).toContain('You can review it once the photo is back on the site.');
    const ownHidden = page({
      hasCorrection: true,
      isUploader: true,
      photo: { ...photo, status: 'hidden' },
    });
    expect(ownHidden).toContain('Someone else can review it once the photo is back on the site.');
    expect(ownHidden).not.toContain('You can review it');
    expect(page({})).toContain('>Correct the details</a>');
    expect(page({ canCorrect: false })).not.toContain('>Correct the details</a>');
  });
});
