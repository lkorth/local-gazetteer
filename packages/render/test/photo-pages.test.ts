import { PHOTO_STATUSES } from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import type { AppContext, ModeratedPhotoView } from '../src/index.js';
import {
  renderAccount,
  renderDeleteOwnPhoto,
  renderModeratedPhoto,
  renderModeratedPhotos,
  renderOwnPhoto,
  renderOwnPhotos,
  renderPhotoForm,
  renderPhotoPage,
  renderRemovedPhoto,
  renderReviewQueue,
} from '../src/index.js';
import {
  ctx as readingCtx,
  deletedPhoto,
  moderation,
  ownAccount,
  photo,
  waitingPhoto,
} from './fixtures.js';

const ctx: AppContext = {
  ...readingCtx,
  account: { displayName: 'Dot', canReview: true },
  csrfToken: 'token-1',
};
const pages = [
  { slug: 'mill', title: 'The <mill>' },
  { slug: 'areas/old-town', title: 'Old Town' },
];
const imagesIn = (html: string) => html.match(/<picture>.*?<\/picture>/gs) ?? [];

describe('the page of a photo', () => {
  const out = renderPhotoPage(readingCtx, photo, []);

  it('shows the photo with what people know about it', () => {
    expect(out).toContain('<h1>Photo by Dot</h1>');
    expect(out).toContain('alt="A &lt;red&gt; brick library"');
    expect(out).toContain('<figcaption>In the spring of 2025</figcaption>');
    expect(out).toContain('href="https://license.example/by-sa" rel="license noopener"');
    expect(out).toContain('<time datetime="2026-03-16T01:00:00.000Z">March 15, 2026</time>');
    expect(out).toContain('<dt>Photo by</dt><dd>Dot</dd>');
    expect(out).not.toContain('<dt>Source</dt>');
  });

  it('says who made something else than a photo, and links to the original', () => {
    const sourceUrl = 'https://maps.example/sheets/4?a=1&b="2"';
    const map = renderPhotoPage(readingCtx, { ...photo, author: 'Crane <Maps>', sourceUrl }, []);
    expect(map).toContain('<h1>By Crane &lt;Maps&gt;</h1>');
    expect(map).toContain('<dt>Made by</dt><dd>Crane &lt;Maps&gt;</dd>');
    expect(map).not.toContain('Photo by');
    expect(map).toContain(
      '<dt>Source</dt><dd><a href="https://maps.example/sheets/4?a=1&amp;b=&quot;2&quot;" rel="nofollow ugc noopener" class="external-link" target="_blank">View the original on maps.example<',
    );
  });

  it('says how wide each file really is, and leads to the largest one', () => {
    const file = `/media/${photo.id}`;
    // The file of 1600 pixels has the 1200 of the photo.
    expect(out).toContain(
      `srcset="${file}-320.webp 320w, ${file}-800.webp 800w, ${file}-1600.webp 1200w"`,
    );
    expect(out).toContain(`<img src="${file}-1200.jpg" width="1200" height="900"`);
    expect(out).toContain(`<a class="photo" href="${file}-1600.webp">`);
  });

  it('links to an original on this site like to any other page of it', () => {
    const sourceUrl = 'https://anytown.example/old-map';
    const map = renderPhotoPage(readingCtx, { ...photo, author: 'Sam', sourceUrl }, []);
    expect(map).toContain(`<a href="${sourceUrl}">View the original on anytown.example</a>`);
  });

  it('lists the pages that show the photo, if there are any', () => {
    expect(out).not.toContain('Pages with this photo');
    const used = renderPhotoPage(readingCtx, photo, pages);
    expect(used).toContain('<h2>Pages with this photo</h2>');
    expect(used).toContain('<li><a href="/mill">The &lt;mill&gt;</a></li>');
    expect(used).toContain('<li><a href="/areas/old-town">Old Town</a></li>');
  });

  it('has a link to the page where moderators decide about the photo', () => {
    expect(out).toContain(`<a href="/admin/photos/${photo.id}">Moderate this photo</a>`);
    expect(out).toContain(`<a href="/account/photos/${photo.id}/correct">Correct the details</a>`);
  });

  it('has a short title', () => {
    const title = (caption: string) =>
      /<title>(.*?) · /.exec(renderPhotoPage(readingCtx, { ...photo, caption }, []))?.[1];
    expect(title('')).toBe('Photo: A &lt;red&gt; brick library');
    expect(title('word '.repeat(30))).toMatch(/^Photo: word .*word…$/);
    expect(title('x'.repeat(200))?.length).toBeLessThan(80);
  });

  it('says nothing about a photo that was removed', () => {
    const removed = renderRemovedPhoto(readingCtx, photo.id);
    expect(removed).toContain('<h1>This photo was removed</h1>');
    expect(removed).toContain('<meta name="robots" content="noindex">');
    expect(imagesIn(removed)).toEqual([]);
    expect(removed).not.toContain('Dot');
  });
});

describe('the form for a photo', () => {
  it('has the file last, because the server reads the text before it', () => {
    const names = [
      ...renderPhotoForm(ctx, { isOn: true }).matchAll(/<(?:input|textarea)[^>]* name="(\w+)"/g),
    ].map(([, name]) => name);
    expect(names.slice(names.indexOf('csrf'))).toEqual([
      'csrf',
      'description',
      'caption',
      'maker',
      'maker',
      'author',
      'license',
      'sourceUrl',
      'photo',
    ]);
  });

  it('keeps what someone typed, and asks for the file again', () => {
    const fields = {
      description: 'A <park>',
      caption: 'In "May"',
      maker: 'other',
      author: 'Sam',
      license: 'Sam said yes',
      sourceUrl: 'maps.example/"4"',
    };
    const out = renderPhotoForm(ctx, { isOn: true, fields, errors: ['choose a photo'] });
    expect(out).toContain('A &lt;park&gt;</textarea>');
    expect(out).toContain('value="In &quot;May&quot;"');
    expect(out).toContain('value="other" required checked');
    expect(out).toContain('value="maps.example/&quot;4&quot;"');
    expect(out).toContain('Choose the photo again.');
    expect(renderPhotoForm(ctx, { isOn: true })).not.toContain('Choose the photo again.');
  });

  it('lets a browser send an own photo with a wrong address in the hidden field', () => {
    const field = /<input id="p-source"[^>]*>/.exec(renderPhotoForm(ctx, { isOn: true }))?.[0];
    expect(field).toContain('inputmode="url"');
    expect(field).not.toMatch(/ (?:type|required|pattern)\b/);
  });

  it('names the license that the own photo gets, if the site has one', () => {
    const { contentLicense, ...site } = ctx.config.site;
    const without = { ...ctx, config: { ...ctx.config, site } };
    const license = { name: 'CC BY-SA 4.0', url: 'https://license.example/by-sa' };
    const withOne = {
      ...ctx,
      config: { ...ctx.config, site: { ...site, contentLicense: contentLicense ?? license } },
    };
    expect(renderPhotoForm(withOne, { isOn: true })).toContain('anyone may use it under');
    expect(renderPhotoForm(without, { isOn: true })).toContain('this site may show it');
  });

  it('is not there if the site takes no photos', () => {
    const out = renderPhotoForm(ctx, { isOn: false });
    expect(out).toContain('This site doesn’t accept photo uploads.');
    expect(out).not.toContain('type="file"');
  });
});

describe('the photos of an account', () => {
  it('shows the picture from the private address, and only while there is one to see', () => {
    for (const status of PHOTO_STATUSES) {
      const images = imagesIn(renderOwnPhoto(ctx, { ...photo, status }, { filesRemain: false }));
      const isShown = status === 'waiting' || status === 'published';
      expect(images, status).toHaveLength(isShown ? 1 : 0);
      const own = `/account/photos/${photo.id}`;
      if (!isShown) continue;
      expect(images[0]).toContain(`${own}/800.webp 800w, ${own}/1600.webp 1200w"`);
      expect(images[0]).toContain(`src="${own}/1200.jpg"`);
    }
  });

  it('is on the account page with small pictures, if the site takes photos', () => {
    const account = (extra: Partial<typeof ownAccount>) =>
      renderAccount(ctx, { ...ownAccount, ...extra });
    expect(account({})).not.toContain('Your photos');
    expect(account({ takesPhotos: true })).toContain('You have no photos yet.');
    const out = account({ photos: [waitingPhoto], takesPhotos: true, hasMorePhotos: true });
    expect(out).toContain('href="/account/photos/new">Add a photo</a>');
    expect(out).toContain('>Waiting for review</span>');
    expect(imagesIn(out)).toHaveLength(1);
    // Only the smallest file, and the room that it needs.
    expect(imagesIn(out)[0]).toMatch(
      /srcset="\S+\/320\.webp"><img class="photo-thumbnail" src="\S+\/1200\.jpg" width="320" height="240" alt="" loading="lazy">/,
    );
    // The site stopped taking photos.
    expect(account({ photos: [photo] })).not.toContain('Add a photo');
  });
});

describe('the line for the text of a page', () => {
  const page = (extra: Partial<typeof photo>) =>
    renderOwnPhoto(ctx, { ...photo, ...extra }, { filesRemain: false });

  it('is on the page of the uploader while the photo can be used', () => {
    expect(page({ description: 'A "red" [mill]' })).toContain(
      `value="![A &quot;red&quot; \\[mill\\]](/media/${photo.id})"`,
    );
    for (const status of PHOTO_STATUSES)
      expect(page({ status }).includes('data-photo-line'), status).toBe(
        status === 'waiting' || status === 'published',
      );
  });

  it('says that a photo that waits can be used already', () => {
    expect(page({ status: 'waiting' })).toContain('once it’s approved');
    expect(page({})).not.toContain('once it’s approved');
  });
});

describe('deleting an own photo', () => {
  const own = (extra: Partial<typeof photo>, filesRemain = false) =>
    renderOwnPhoto(ctx, { ...photo, ...extra }, { filesRemain });
  const link = `href="/account/photos/${photo.id}/delete">Delete this photo</a>`;

  it('starts at the page of the photo, in every state', () => {
    for (const status of PHOTO_STATUSES)
      if (status !== 'deleted') expect(own({ status }), status).toContain(link);
    expect(own(deletedPhoto)).not.toContain(link);
  });

  it('asks once more, and says what stays', () => {
    const out = renderDeleteOwnPhoto(ctx, photo, []);
    expect(out).toContain(`method="post" action="/account/photos/${photo.id}/delete"`);
    expect(out).toContain('name="version" value="1"');
    expect(imagesIn(out)).toHaveLength(1);
    expect(out).toContain('says that it was removed');
    expect(out).toContain('stays in the page’s old versions');
    expect(out).not.toContain('These pages show the photo.');
    const used = renderDeleteOwnPhoto(ctx, photo, pages);
    expect(used).toContain('These pages show the photo.');
    expect(used).toContain('<a href="/mill">');
    expect(renderDeleteOwnPhoto(ctx, waitingPhoto, pages)).toContain('readers don’t see it there');
    const waiting = renderDeleteOwnPhoto(ctx, waitingPhoto, [], ['someone was <faster>']);
    expect(waiting).not.toContain('says that it was removed');
    expect(waiting).toContain('omeone was &lt;faster&gt;');
  });

  it('leaves who did it, and no words about the photo', () => {
    const out = own(deletedPhoto, true);
    expect(out).toContain('You deleted this photo.');
    expect(out).toContain('Some of its files are still stored.');
    expect(out).not.toContain('What it shows');
    expect(out).not.toContain('Photo by');
    expect(own({ ...deletedPhoto, deletedBy: 'admin' })).toContain('An admin deleted this photo.');
    const badges = (deletedBy: 'uploader' | 'admin') => {
      const list = { photos: [{ ...deletedPhoto, deletedBy }], page: 1, hasNext: false };
      return [renderOwnPhotos(ctx, list), renderModeratedPhotos(ctx, list)].map((html) => {
        expect(html).toContain('>A deleted photo</a>');
        return /<span class="badge[^>]*>([^<]*)</.exec(html)?.[1];
      });
    };
    expect(badges('uploader')).toEqual(['Deleted by you', 'Deleted by the uploader']);
    expect(badges('admin')).toEqual(['Deleted by an admin', 'Deleted by an admin']);
  });
});

describe('the photos for moderators', () => {
  it('are in the review queue as small pictures, with a form each', () => {
    const out = renderReviewQueue(ctx, [], [waitingPhoto]);
    expect(imagesIn(out)).toEqual([
      expect.stringContaining(`srcset="/admin/photos/${waitingPhoto.id}/320.webp"`),
    ]);
    expect(out).toContain(`action="/admin/photos/${waitingPhoto.id}"`);
    expect(out).toContain('name="version" value="1"');
    expect(out).toContain('<p>By Sam. License or permission: Sam said yes</p>');
    expect(out).toContain('View the original on maps.example<');
    const own = renderReviewQueue(ctx, [], [{ ...waitingPhoto, author: null, sourceUrl: null }]);
    expect(own).toContain('<p>Photo by the uploader. License');
    expect(own).not.toContain('Source:');
    expect(out).not.toContain('Nothing is waiting');
  });

  it('are all in one list, and only a deleted one has no picture', () => {
    const photos = PHOTO_STATUSES.map((status) =>
      status === 'deleted' ? deletedPhoto : { ...photo, status },
    );
    const out = renderModeratedPhotos(ctx, { photos, page: 1, hasNext: true });
    expect(imagesIn(out)).toHaveLength(photos.length - 1);
    expect(out).toContain('href="/admin/photos?page=2">Older photos</a>');
    expect(out).toContain('Dot, <time');
  });

  it('have a page with a form for each decision that the role allows', () => {
    const page = (extra: Partial<ModeratedPhotoView>) =>
      renderModeratedPhoto(
        { ...ctx, moderation },
        { photo, actions: [], changes: [], pages: [], filesRemain: false, ...extra },
      );
    const actions = (html: string) =>
      [...html.matchAll(/name="action" value="(\w+)"/g)].map(([, action]) => action);
    expect(actions(page({ actions: ['hide', 'delete'] }))).toEqual(['hide', 'delete']);
    expect(actions(page({ actions: ['approve', 'reject'] }))).toEqual(['approve', 'reject']);
    expect(page({})).not.toContain('Pages with this photo');
    const words = (status: (typeof PHOTO_STATUSES)[number]) => {
      const html = page({ photo: { ...photo, status }, pages });
      expect(html).toContain('<a href="/mill">');
      return /<h2>Pages with this photo<\/h2>\s*<p>(.*?)<\/p>/.exec(html)?.[1];
    };
    expect(words('published')).toContain('These pages show the photo.');
    expect(words('hidden')).toContain('in its place');
    expect(words('rejected')).toContain('Readers don’t see the photo');
    const deleted = page({
      photo: deletedPhoto,
      filesRemain: true,
      changes: [{ action: 'delete-own', actorName: 'Dot', at: photo.createdAt, reason: '' }],
    });
    expect(imagesIn(deleted)).toEqual([]);
    expect(deleted).toContain('Some of its files are still stored.');
    expect(deleted).toContain('<h1>A deleted photo</h1>');
    expect(deleted).toContain('Dot deleted their own photo.');
    const corrected = page({
      changes: [
        {
          action: 'correct',
          actorName: 'Dot',
          at: photo.createdAt,
          fields: ['author', 'sourceUrl'],
          proposerName: null,
          reason: '',
        },
      ],
    });
    expect(corrected).toContain(
      '<li><p>Dot corrected the photo’s details: maker, web address of the original.</p> <span',
    );
    const decided = page({
      changes: [
        {
          action: 'reject-correction',
          actorName: 'Ann',
          at: photo.createdAt,
          fields: ['caption'],
          proposerName: 'Sam <3',
          reason: 'It’s <wrong>',
        },
        {
          action: 'withdraw-correction',
          actorName: 'Sam',
          at: photo.createdAt,
          fields: [],
          proposerName: null,
          reason: '',
        },
      ],
    });
    expect(decided).toContain(
      '<p>Ann rejected a correction by Sam &lt;3: caption.</p><p>It’s &lt;wrong&gt;</p>',
    );
    expect(decided).toContain('<p>Sam withdrew their correction.</p> <span');
    const sent = page({
      actions: ['hide', 'delete'],
      sent: { action: 'delete', reason: 'A <child>', errors: ['someone else was faster'] },
    });
    expect(sent.match(/A &lt;child&gt;/g)).toHaveLength(1);
  });
});
