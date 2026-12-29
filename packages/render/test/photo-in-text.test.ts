import type { Photo } from '@local-gazetteer/core';
import { PHOTO_STATUSES, renderPhotos } from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import type { PhotoViewer } from '../src/index.js';
import { photoInText } from '../src/index.js';
import { deletedPhoto, photo } from './fixtures.js';

const uploader: PhotoViewer = { id: photo.uploaderId, trustLevel: 'new' };
const stranger: PhotoViewer = { id: 'u-else', trustLevel: 'new' };
const reviewer: PhotoViewer = { id: 'u-reviewer', trustLevel: 'trusted' };
const everyone = [null, stranger, uploader, reviewer];

const neverPublic = (status: Photo['status']): Photo => ({
  ...(status === 'deleted' ? deletedPhoto : photo),
  status,
  publishedAt: null,
});
const show = (one: Photo, viewer: PhotoViewer | null) =>
  renderPhotos([one.id], {
    siteOrigin: 'https://anytown.example',
    photo: () => photoInText(one, viewer),
  });

describe('a photo in the text of a page', () => {
  it('is the same for everyone while it is public', () => {
    const outputs = new Set(everyone.map((viewer) => show(photo, viewer)));
    expect(outputs.size).toBe(1);
    expect([...outputs][0]).toContain(`src="/media/${photo.id}-1200.jpg"`);
  });

  it('is a block with no word about it after it was removed, for everyone', () => {
    for (const status of ['hidden', 'deleted'] as const)
      for (const viewer of everyone)
        expect(show({ ...photo, status }, viewer)).toBe(
          '<p class="photo-removed">This photo was removed</p>',
        );
  });

  it('is nothing for readers and strangers if it never was public', () => {
    for (const status of PHOTO_STATUSES.filter((s) => s !== 'published' && s !== 'hidden'))
      for (const viewer of [null, stranger])
        expect(photoInText(neverPublic(status), viewer), status).toBeUndefined();
  });

  it('waits, for its uploader and for reviewers, each with addresses that they may open', () => {
    const waiting = neverPublic('waiting');
    const own = show(waiting, uploader);
    expect(own).toContain(`src="/account/photos/${photo.id}/1200.jpg"`);
    expect(own).toContain(`<a href="/account/photos/${photo.id}">Photo by Dot</a>`);
    expect(own).toContain('This photo is waiting for review.');
    expect(own).not.toContain('Decide');
    const review = show(waiting, reviewer);
    expect(review).toContain(`src="/admin/photos/${photo.id}/1200.jpg"`);
    expect(review).toContain(`<a href="/admin/photos/${photo.id}">Review this photo</a>`);
    // Someone who sent it and reviews gets the page where they can decide.
    expect(show(waiting, { ...reviewer, id: photo.uploaderId })).toBe(review);
  });

  it('says why nothing shows, to its uploader and to reviewers', () => {
    for (const viewer of [uploader, reviewer]) {
      expect(show(neverPublic('rejected'), viewer)).toContain('A reviewer rejected this photo');
      expect(show(neverPublic('deleted'), viewer)).toContain('was deleted before readers saw it');
      expect(show(neverPublic('rejected'), viewer)).not.toMatch(/<img|brick/);
    }
  });
});
