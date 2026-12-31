import type { Photo, QueuedTarget } from '@local-gazetteer/core';
import {
  PHOTO_FILE_PROBLEMS,
  PHOTO_WIDTHS,
  RATE_LIMITS,
  cleanPhoto,
  photoFilePath,
  photoPath,
} from '@local-gazetteer/core';
import {
  SECRETS,
  exif,
  join,
  pngChunk,
  pngHeader,
  PNG_START,
  smallPng,
  testConfig,
  text,
  webpChunk,
  webpExtended,
  webpFile,
  withJpegMetadata,
} from '@local-gazetteer/core/testing';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  changePhoto,
  cleanUpPhotos,
  rebuildAll,
  remakePhotoSizes,
  renderQueued,
  storePhoto,
} from '../src/index.js';
import { readPhotoForm } from '../src/photo-form.js';
import { cacheKeyFor } from '../src/serve.js';
import { ORIGIN, pauseAfter, pauseBefore, waitingKeys } from './helpers.js';
import type { RequestOptions, Visitor } from './http.js';
import { call, get, postForm, signedIn } from './http.js';
import {
  FIELDS,
  FORM_TYPE,
  changedImages,
  colorAt,
  fileBytes,
  formBody,
  images,
  photoDeps,
  photos,
  picture,
  rowsIn,
  storedFiles,
  upload,
  uploaded,
} from './photo-helpers.js';
import worker from './worker.js';

afterEach(() => vi.restoreAllMocks());

const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

const asText = (bytes: Uint8Array) => new TextDecoder('windows-1252').decode(bytes);

const file = ({ id }: Photo, width = 320) => photoFilePath(id, { width, format: 'webp' });
const jpegFile = ({ id }: Photo) => photoFilePath(id, { width: 1200, format: 'jpg' });

/** The keys in R2 of the files that the site made, the JPEG file last. */
const madeFiles = ({ id, widths }: Photo) => [
  ...widths.map((width) => `media/${id}/${width}.webp`),
  `media/${id}/1200.jpg`,
];

async function decide(
  photo: Photo,
  action: string,
  visitor: Visitor | null,
  {
    reason = 'Not a place',
    version,
    ...options
  }: RequestOptions & {
    reason?: string;
    version?: number;
  } = {},
) {
  return postForm(
    `/admin/photos/${photo.id}`,
    { action, reason, version: String(version ?? photo.version) },
    { visitor, ...options },
  );
}

async function stored(id: string): Promise<Photo> {
  const photo = await photos().find(id);
  if (!photo) throw new Error(`There is no photo ${id}`);
  return photo;
}

const auditRows = async () =>
  (
    await env.DB.prepare(
      'SELECT action, actor_id, target, detail FROM audit_log ORDER BY rowid',
    ).all<{
      action: string;
      actor_id: string;
      target: string;
      detail: string;
    }>()
  ).results;

/** No trace of an upload: no file, no row, and no note for the scheduled job. */
async function expectNothingStored() {
  expect(await storedFiles()).toEqual([]);
  expect(await rowsIn('photos')).toBe(0);
  expect(await rowsIn('photo_cleanup')).toBe(0);
}

const slotsTaken = async () =>
  (await env.DB.prepare("SELECT SUM(count) AS n FROM rate_limits WHERE key LIKE 'photo:%'").first<
    number | null
  >('n')) ?? 0;

describe('an upload', () => {
  it('by a trusted account is public at once, in every size', async () => {
    const visitor = await signedIn('trusted', { name: 'Dot' });
    const photo = await uploaded(visitor, { file: await picture('image/jpeg', 1000, 500) });
    expect(photo).toMatchObject({
      description: FIELDS.description,
      caption: FIELDS.caption,
      author: null,
      license: testConfig.site.contentLicense?.name,
      width: 1000,
      height: 500,
      widths: [320, 800, 1600],
      status: 'published',
    });
    const page = await get(photoPath(photo.id));
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<h1>Photo by Dot</h1>');
    for (const [path, type, real] of [
      [file(photo, 320), 'image/webp', 320],
      [file(photo, 800), 'image/webp', 800],
      [file(photo, 1600), 'image/webp', 1000],
      [jpegFile(photo), 'image/jpeg', 1000],
    ] as const) {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe(type);
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('content-security-policy')).toMatch(/^default-src 'none'/);
      expect(response.headers.get('cache-control')).toBe('public, max-age=300');
      expect(response.headers.get('cache-tag')).toBeNull();
      const made = cleanPhoto(new Uint8Array(await response.arrayBuffer()));
      expect(made).toMatchObject({ photo: { type, width: real, height: real / 2 } });
    }
    expect(await rowsIn('photo_cleanup')).toBe(0);
    expect(await waitingKeys()).toEqual([]);
  });

  it('has a JPEG file of 1200 pixels, with white where the photo is transparent', async () => {
    // The offline binding makes these places black, so this looks only at what it was asked for.
    const asked: [string, ImageTransform][] = [];
    const IMAGES = changedImages({
      onOutput: ({ format }, transform) => void asked.push([format, transform]),
    });
    const photo = await uploaded(await signedIn(), {
      file: await picture('image/png', 1500, 600),
      bindings: { ...env, IMAGES },
    });
    expect(asked).toEqual([
      ['image/webp', { width: 1600 }],
      ['image/webp', { width: 800 }],
      ['image/webp', { width: 320 }],
      ['image/jpeg', { width: 1200, background: '#ffffff' }],
    ]);
    expect(cleanPhoto(await fileBytes(`media/${photo.id}/1200.jpg`))).toMatchObject({
      photo: { type: 'image/jpeg', width: 1200, height: 480 },
    });
  });

  it('keeps no metadata in any file, the original included', async () => {
    const dirty = withJpegMetadata(await picture());
    for (const secret of SECRETS) expect(asText(dirty)).toContain(secret);
    const photo = await uploaded(await signedIn(), { file: dirty });
    const keys = await storedFiles();
    expect(keys.sort()).toEqual([`media-originals/${photo.id}`, ...madeFiles(photo)].sort());
    for (const key of keys) {
      const bytes = await fileBytes(key);
      expect(asText(bytes), key).not.toMatch(/SECRET|Exif|xmp|Photoshop/i);
    }
  });

  it('keeps no metadata that the binding leaves in the JPEG file', async () => {
    const IMAGES = changedImages({
      after: (made) => (made[0] === 0xff ? withJpegMetadata(made, 6) : made),
    });
    const photo = await uploaded(await signedIn(), { bindings: { ...env, IMAGES } });
    const jpeg = await fileBytes(`media/${photo.id}/1200.jpg`);
    expect(asText(jpeg)).not.toMatch(/SECRET|Exif|xmp|Photoshop/i);
    expect(await colorAt(jpeg, 0.3, 0.1)).toBe('green');
  });

  it('never gives R2 a file with metadata, not even for a moment', async () => {
    const put = vi.fn<(key: string, value: unknown) => void>();
    const CONTENT = new Proxy(env.CONTENT, {
      get(target, name) {
        const value: unknown = Reflect.get(target, name);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (name === 'put') put(String(args[0]), args[1]);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    await uploaded(await signedIn(), {
      file: withJpegMetadata(await picture(), 6),
      bindings: { ...env, CONTENT },
    });
    const written = put.mock.calls.filter(([key]) => key.startsWith('media'));
    expect(written.length).toBeGreaterThan(2);
    for (const [key, value] of written)
      expect(asText(value as Uint8Array), key).not.toContain('SECRET');
  });

  it('shows the photo with the right side up, also in sizes that are made again', async () => {
    // Turned by a quarter to the right: the green top is then on the right side.
    const photo = await uploaded(await signedIn(), { file: withJpegMetadata(await picture(), 6) });
    expect(photo).toMatchObject({ width: 400, height: 600 });
    const check = async () => {
      for (const [index, key] of madeFiles(photo).entries()) {
        const bytes = await fileBytes(key);
        const { photo: made } = cleanPhoto(bytes.slice()) as { photo: { width: number } };
        expect(made).toMatchObject({ width: Math.min(photo.widths[index] ?? 1200, 400) });
        expect(await colorAt(bytes, 0.95, 0.5)).toBe('green');
        expect(await colorAt(bytes, 0.3, 0.1)).toBe('red');
        expect(await colorAt(bytes, 0.3, 0.9)).toBe('blue');
      }
    };
    await check();
    await env.CONTENT.delete(madeFiles(photo));
    expect(await remakePhotoSizes(photoDeps(), images(), photo.id)).toBe(true);
    await check();
  });

  it.each(['image/png', 'image/webp'] as const)('takes a photo of the type %s', async (type) => {
    const photo = await uploaded(await signedIn(), { file: await picture(type) });
    expect(photo).toMatchObject({ width: 600, height: 400 });
    const original = await env.CONTENT.head(`media-originals/${photo.id}`);
    expect(original?.httpMetadata?.contentType).toBe(type);
  });

  it('turns a PNG and a WebP photo too', async () => {
    const [png, webp] = [await picture('image/png'), await picture('image/webp')];
    // Behind the header of the PNG, which has 33 bytes with the signature.
    const turned = [
      join(png.subarray(0, 33), pngChunk('eXIf', exif(6)), png.subarray(33)),
      webpFile(webpExtended(8, 600, 400), webp.subarray(12), webpChunk('EXIF', exif(6))),
    ];
    const visitor = await signedIn();
    for (const bytes of turned) {
      const photo = await uploaded(visitor, { file: bytes });
      expect(photo).toMatchObject({ width: 400, height: 600 });
      for (const key of madeFiles(photo)) {
        const made = await fileBytes(key);
        expect(await colorAt(made, 0.95, 0.5)).toBe('green');
        expect(await colorAt(made, 0.3, 0.1)).toBe('red');
      }
    }
  });

  it('never turns a photo twice if the binding leaves the orientation in the file', async () => {
    const IMAGES = changedImages({
      after(made) {
        if (made[0] === 0xff) return withJpegMetadata(made, 6);
        const { photo } = cleanPhoto(made.slice()) as { photo: { width: number; height: number } };
        const start = webpExtended(8, photo.width, photo.height);
        return webpFile(start, made.subarray(12), webpChunk('EXIF', exif(6)));
      },
    });
    const file = withJpegMetadata(await picture(), 6);
    const photo = await uploaded(await signedIn(), { file, bindings: { ...env, IMAGES } });
    for (const key of madeFiles(photo)) {
      const made = await fileBytes(key);
      expect(asText(made)).not.toMatch(/exif/i);
      expect(await colorAt(made, 0.95, 0.5)).toBe('green');
    }
  });

  it('is refused if the binding leaves the photo on its side', async () => {
    quiet();
    const IMAGES = changedImages({
      before(bytes) {
        const result = cleanPhoto(bytes, { keepsOrientation: false });
        if (!result.ok) throw new Error(result.problem);
        return result.photo.bytes;
      },
    });
    const bindings = { ...env, IMAGES };
    const visitor = await signedIn();
    const file = withJpegMetadata(await picture(), 6);
    expect((await upload(visitor, file, { bindings })).status).toBe(422);
    await expectNothingStored();
    // A photo that lies the right way is not affected.
    await uploaded(visitor, { bindings });
  });

  it('never uses the name of the file', async () => {
    const name = '../../../map/%22><script>alert(1)</script>.svg';
    const photo = await uploaded(await signedIn(), { fileName: name });
    const everything = JSON.stringify([
      await storedFiles(),
      (await env.DB.prepare('SELECT * FROM photos').all()).results,
      await (await get(photoPath(photo.id))).text(),
    ]);
    expect(everything).not.toMatch(/alert|\.svg|\.\.\//);
  });

  it('by a new account waits for review, and only its author and reviewers see it', async () => {
    const author = await signedIn('new');
    const photo = await uploaded(author);
    expect(photo).toMatchObject({ status: 'waiting', publishedAt: null });

    const reviewer = await signedIn('trusted');
    const other = await signedIn('new', { id: 'u-other' });
    const own = `/account/photos/${photo.id}`;
    const review = `/admin/photos/${photo.id}`;
    for (const [path, visitor, status] of [
      [`${own}/320.webp`, author, 200],
      [`${review}/320.webp`, reviewer, 200],
      [`${own}/320.webp`, other, 404],
      [`${own}/320.webp`, reviewer, 404],
      [`${own}/320.webp`, null, 404],
      [`${review}/320.webp`, author, 404],
      [`${review}/320.webp`, null, 404],
      [`${own}/1200.jpg`, author, 200],
      [`${review}/1200.jpg`, reviewer, 200],
      [`${own}/1200.jpg`, other, 404],
      [`${own}/1200.jpg`, reviewer, 404],
      [`${own}/1200.jpg`, null, 404],
      [`${review}/1200.jpg`, author, 404],
      [`${review}/1200.jpg`, null, 404],
      [own, author, 200],
      [own, other, 404],
      [review, reviewer, 200],
      [review, other, 403],
      [review, null, 303],
    ] as const) {
      const response = await get(path, { visitor });
      expect(response.status, `${path} for ${visitor?.id}`).toBe(status);
      expect(response.headers.get('cache-control'), path).toBe('no-store');
    }
    // A public address answers as for a photo that does not exist.
    const unknown = 'f'.repeat(32);
    const files = [
      { width: 320, format: 'webp' },
      { width: 1200, format: 'jpg' },
    ] as const;
    for (const path of [photoPath, ...files.map((it) => (id: string) => photoFilePath(id, it))]) {
      const response = await get(path(photo.id), { visitor: author });
      const nothing = await get(path(unknown), { visitor: author });
      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect((await response.text()).replaceAll(photo.id, unknown)).toBe(await nothing.text());
      expect(await caches.default.match(cacheKeyFor(ORIGIN, path(photo.id)))).toBeUndefined();
    }
  });

  it('answers someone who only asks about a file that waits', async () => {
    const author = await signedIn('new');
    const photo = await uploaded(author);
    const reviewer = await signedIn('trusted');
    for (const [area, visitor, name, type] of [
      ['account', author, '320.webp', 'image/webp'],
      ['admin', reviewer, '320.webp', 'image/webp'],
      ['account', author, '1200.jpg', 'image/jpeg'],
      ['admin', reviewer, '1200.jpg', 'image/jpeg'],
    ] as const) {
      const { size } = (await env.CONTENT.head(`media/${photo.id}/${name}`)) ?? {};
      const request = new Request(`${ORIGIN}/${area}/photos/${photo.id}/${name}`, {
        method: 'HEAD',
        headers: { cookie: visitor.cookie },
      });
      const response = await call(request);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe(type);
      expect(response.headers.get('content-length')).toBe(String(size));
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect((await response.arrayBuffer()).byteLength).toBe(0);
    }
  });

  it('has no address for the original', async () => {
    const admin = await signedIn('admin');
    const { id } = await uploaded(admin);
    for (const path of [
      `/media-originals/${id}`,
      `/media/${id}/original`,
      `/media/${id}-0.webp`,
      `/media/..%2Fmedia-originals%2F${id}`,
      `/media/../media-originals/${id}`,
      `/media/${id}/320.webp`,
      `/account/photos/${id}/original.webp`,
      `/admin/photos/${id}/..%2F..%2Fmedia-originals%2F${id}`,
    ])
      expect((await get(path, { visitor: admin })).status, path).toBe(404);
  });
});

describe('an upload that is refused', () => {
  const fields = {
    description: 'Words <I> typed',
    maker: 'other',
    author: 'Sam "S"',
    license: 'Yes',
  };

  async function expectForm(response: Response, status: number, problem: string) {
    expect(response.status, problem).toBe(status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const html = (await response.text()).replaceAll('&#39;', "'");
    expect(html).toContain(problem);
    expect(html).toContain('Words &lt;I&gt; typed</textarea>');
    expect(html).toContain('value="Sam &quot;S&quot;"');
    expect(html).toContain('value="other" required checked');
    expect(html).toContain('Choose the photo again.');
    await expectNothingStored();
    return html;
  }

  it('gives the text back for every file that the site does not take', async () => {
    quiet();
    const visitor = await signedIn();
    const jpeg = await picture();
    const files: [keyof typeof PHOTO_FILE_PROBLEMS, Uint8Array | null][] = [
      ['missing', null],
      ['missing', new Uint8Array(0)],
      ['type', text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
      ['type', text('GIF89a and more')],
      ['type', text('<!doctype html><script>alert(1)</script>')],
      ['heif', join([0, 0, 0, 24], text('ftypheic and more'))],
      ['animation', smallPng(pngChunk('acTL', new Uint8Array(8)))],
      ['damaged', jpeg.subarray(0, jpeg.length - 20)],
      ['pixels', join(PNG_START, pngHeader(9000, 9000), pngChunk('IDAT', [1]), pngChunk('IEND'))],
      ['pixels', join(PNG_START, pngHeader(12001, 1), pngChunk('IDAT', [1]), pngChunk('IEND'))],
    ];
    for (const [problem, bytes] of files) {
      const response = await upload(visitor, bytes, { fields });
      await expectForm(response, 422, PHOTO_FILE_PROBLEMS[problem]);
    }
    expect(await slotsTaken()).toBe(0);
  });

  it('counts a file that looks right until someone decodes it', async () => {
    quiet();
    const response = await upload(await signedIn(), smallPng(), { fields });
    await expectForm(response, 422, PHOTO_FILE_PROBLEMS.damaged);
    expect(await slotsTaken()).toBe(1);
  });

  it('stores only the photo of a file that is something else too', async () => {
    const script = '<script>alert(document.domain)</script>';
    const both = join(await picture(), text(`%PDF-1.7 PK\u0003\u0004 ${script}`));
    await uploaded(await signedIn(), { file: both });
    for (const key of await storedFiles())
      expect(asText(await fileBytes(key)), key).not.toContain('script');
  });

  /** A form with a file of this many megabytes, and how many of them the server took. */
  function largeForm(visitor: Visitor | null, megabytes: number, start = 'ÿØÿ') {
    const all = { csrf: visitor?.csrf ?? '', ...FIELDS, ...fields };
    const head = formBody(all, text(start)).slice(0, -36);
    const state = { sent: 0 };
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(head),
      pull(controller) {
        if (state.sent++ < megabytes) controller.enqueue(new Uint8Array(1_000_000));
        else controller.close();
      },
    });
    return { state, body, length: String(head.length + megabytes * 1_000_000) };
  }

  it('reads and forgets a file that is too large', async () => {
    // A browser that still sends when the answer comes can lose the answer.
    const visitor = await signedIn();
    const { state, body, length } = largeForm(visitor, 30);
    const headers = { 'content-length': length };
    const response = await upload(visitor, null, { body, headers });
    await expectForm(response, 413, PHOTO_FILE_PROBLEMS['too-large']);
    expect(state.sent).toBeGreaterThan(30);
  });

  it('waits only for the rest of a form that a browser can have sent', async () => {
    const visitor = await signedIn();
    const stranger = { ...visitor, csrf: 'another' };
    const cases: [Visitor | null, number, string | null, number, string][] = [
      // Browsers always say how long a form is.
      [visitor, 40, null, 411, PHOTO_FILE_PROBLEMS['no-length']],
      [null, 40, null, 401, 'You’re signed out'],
      // Cloudflare refuses a request of this length on most plans.
      [visitor, 40, '200000000', 413, PHOTO_FILE_PROBLEMS['too-large']],
      // Nobody knows who sends these, so only a photo of the usual size gets that much time.
      [null, 40, 'right', 401, 'You’re signed out'],
      [stranger, 40, 'right', 403, 'Your session changed while this page was open'],
    ];
    for (const [who, megabytes, says, status, problem] of cases) {
      const { state, body, length } = largeForm(who, megabytes);
      const headers = { 'content-length': says === 'right' ? length : says };
      const response = await upload(who, null, { body, headers });
      await expectForm(response, status, problem);
      expect(state.sent, `${status}, ${says}`).toBeLessThan(5);
    }
    // Someone whose session ended gets the text back.
    const { state, body, length } = largeForm(null, 19);
    const response = await upload(null, null, { body, headers: { 'content-length': length } });
    await expectForm(response, 401, 'You’re signed out');
    expect(state.sent).toBeGreaterThan(19);
  });

  it('looks at the first bytes of a file before it reads the rest', async () => {
    const { state, body, length } = largeForm(null, 15, '<svg xmlns="http://www.w3.org/2000/svg">');
    const request = new Request(ORIGIN, {
      method: 'POST',
      body,
      headers: { 'content-length': length, 'content-type': FORM_TYPE },
    });
    const form = await readPhotoForm(request);
    if (form.file.status !== 'ready') throw new Error(form.file.status);
    expect(await form.file.read()).toEqual({ ok: false, problem: 'type' });
    expect(state.sent).toBeLessThan(5);
  });

  it('takes a form in very small pieces without reading its start again and again', async () => {
    const decode = vi.spyOn(TextDecoder.prototype, 'decode');
    const visitor = await signedIn();
    const caption = 'x'.repeat(30_000);
    const whole = formBody({ csrf: visitor.csrf, ...FIELDS, ...fields, caption }, await picture());
    let at = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (at < whole.length) controller.enqueue(whole.slice(at, (at += 50)));
        else controller.close();
      },
    });
    const headers = { 'content-length': String(whole.length) };
    await expectForm(await upload(visitor, null, { body, headers }), 422, 'The caption must be');
    const read = decode.mock.calls.reduce(
      (sum, [bytes]) => sum + ((bytes as Uint8Array | undefined)?.byteLength ?? 0),
      0,
    );
    expect(read).toBeLessThan(300_000);
  });

  it('notices a form that breaks off or is longer than it says', async () => {
    quiet();
    const visitor = await signedIn();
    const body = formBody({ csrf: visitor.csrf, ...FIELDS, ...fields }, await picture());
    for (const [sent, length] of [
      [body.subarray(0, body.length - 30), body.length],
      [body, body.length - 30],
    ] as const)
      await expectForm(
        await upload(visitor, null, { body: sent, headers: { 'content-length': String(length) } }),
        422,
        PHOTO_FILE_PROBLEMS.damaged,
      );
  });

  it('needs a session, its token, and a form on this site', async () => {
    const visitor = await signedIn();
    const jpeg = await picture();
    await expectForm(await upload(null, jpeg, { fields }), 401, 'You’re signed out');
    await expectForm(
      await upload(visitor, jpeg, { fields: { ...fields, csrf: 'another' } }),
      403,
      'Your session changed while this page was open',
    );
    const elsewhere = await upload(visitor, jpeg, { headers: { origin: 'https://evil.example' } });
    expect(elsewhere.status).toBe(403);
    await expectNothingStored();
    expect((await get('/account/photos/new')).headers.get('location')).toMatch(/^\/login\?next=/);
  });

  it('is refused for a suspended account', async () => {
    const visitor = await signedIn('trusted', { status: 'suspended' });
    await expectForm(await upload(visitor, await picture(), { fields }), 401, 'You’re signed out');
  });

  it('says so if the site has no binding, and everything else works', async () => {
    const visitor = await signedIn('admin');
    const bindings = { ...env };
    delete bindings.IMAGES;
    const options = { visitor, bindings };
    const form = await (await get('/account/photos/new', options)).text();
    expect(form).toContain('This site doesn’t accept photo uploads.');
    expect(form).not.toContain('type="file"');
    const response = await upload(visitor, await picture(), options);
    expect(response.status).toBe(503);
    await expectNothingStored();
    const account = await get('/account', options);
    expect(account.status).toBe(200);
    expect(await account.text()).not.toContain('/account/photos');
    expect((await get('/admin/photos', options)).status).toBe(200);
  });

  it('says so if the allowance for this month is used up, and gives the slot back', async () => {
    quiet();
    const fail = () => Promise.reject(Object.assign(new Error('used up'), { code: 9422 }));
    const chain = { transform: () => chain, output: fail };
    const IMAGES = { input: () => chain } as unknown as ImagesBinding;
    const response = await upload(await signedIn(), await picture(), {
      fields,
      bindings: { ...env, IMAGES },
    });
    await expectForm(
      response,
      503,
      'The site has reached its limit for processing photos this month',
    );
    expect(await slotsTaken()).toBe(0);
  });

  it('gives the text back if the database or the storage stops answering', async () => {
    quiet();
    const visitor = await signedIn();
    const down = () => {
      throw new Error('D1_ERROR: no answer');
    };
    const noDatabase = { ...env, DB: { prepare: down, batch: down } as unknown as D1Database };
    const noStorage = {
      ...env,
      CONTENT: new Proxy(env.CONTENT, {
        get: (target, name) =>
          name === 'put'
            ? () => Promise.reject(new Error('R2 is down'))
            : (Reflect.get(target, name) as () => unknown).bind(target),
      }),
    };
    const headers = { accept: 'text/html' };
    for (const [bindings, status, problem] of [
      [noDatabase, 503, 'the photo isn’t saved'],
      [noStorage, 500, 'your photo may not have been saved'],
    ] as const) {
      const response = await upload(visitor, await picture(), { fields, headers, bindings });
      expect(response.status).toBe(status);
      const html = await response.text();
      expect(html).toContain(problem);
      expect(html).toContain('Words &lt;I&gt; typed</textarea>');
      expect(html).toContain(`name="csrf" value="${visitor.csrf}"`);
    }
    // The job still has the note, in case a file was written after all.
    expect(await rowsIn('photo_cleanup')).toBe(1);
    expect(await storedFiles()).toEqual([]);
  });
});

describe('the limit of uploads', () => {
  it('holds for uploads at the same moment, and is lower for a new account', async () => {
    const visitor = await signedIn('new');
    const { requests } = RATE_LIMITS.photoNew;
    const jpeg = await picture('image/jpeg', 40, 30);
    await uploaded(visitor, { file: jpeg });
    await env.DB.prepare('UPDATE rate_limits SET count = ?')
      .bind(requests - 2)
      .run();
    const responses = await Promise.all(Array.from({ length: 5 }, () => upload(visitor, jpeg)));
    expect(responses.map((r) => r.status).sort()).toEqual([303, 303, 429, 429, 429]);
    const refused = responses.find((r) => r.status === 429);
    expect(Number(refused?.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await refused?.text()).toContain(`reached your limit of ${requests} photos a day`);
    expect(await rowsIn('photos')).toBe(3);
  });

  it('refuses photos if nobody can count them', async () => {
    quiet();
    const DB = new Proxy(env.DB, {
      get(target, name) {
        const value: unknown = Reflect.get(target, name);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (name === 'prepare' && String(args[0]).includes('rate_limits'))
            throw new Error('D1_ERROR: no answer');
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    const response = await upload(await signedIn(), await picture(), { bindings: { ...env, DB } });
    expect(response.status).toBe(503);
    await expectNothingStored();
  });
});

describe('an account that changes during its upload', () => {
  const details = {
    description: 'A park',
    caption: '',
    author: null,
    license: null,
    licenseUrl: null,
  };
  const uploader = {
    id: 'u-trusted',
    trustLevel: 'trusted',
    publishedEditCount: 0,
    status: 'active',
  } as const;

  async function during(change: string) {
    await signedIn('trusted');
    const cleaned = cleanPhoto(await picture());
    if (!cleaned.ok) throw new Error(cleaned.problem);
    const deps = photoDeps();
    const stop = pauseBefore(deps.photos, 'insert');
    const work = storePhoto(deps, images(), cleaned.photo, details, uploader);
    await stop.reachedBy(work);
    expect((await storedFiles()).length).toBeGreaterThan(1);
    await env.DB.prepare(change).run();
    stop.resume();
    return work;
  }

  it('stores nothing after a suspension', async () => {
    const outcome = await during("UPDATE users SET status = 'suspended' WHERE id = 'u-trusted'");
    expect(outcome).toEqual({ ok: false });
    expect(await storedFiles()).toEqual([]);
    expect(await rowsIn('photos')).toBe(0);
  });

  it('lets the photo wait if the account is new again', async () => {
    const outcome = await during("UPDATE users SET trust_level = 'new' WHERE id = 'u-trusted'");
    expect(outcome).toMatchObject({ ok: true, status: 'waiting' });
    expect(await photos().countWaiting()).toBe(1);
  });
});

describe('a decision about a photo', () => {
  it('publishes a photo that waits, from the queue', async () => {
    const photo = await uploaded(await signedIn('new'));
    const reviewer = await signedIn('trusted');
    const queue = await (await get('/admin/review', { visitor: reviewer })).text();
    expect(queue).toContain(`srcset="/admin/photos/${photo.id}/320.webp"`);
    const response = await decide(photo, 'approve', reviewer);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/admin/review');
    expect((await get(photoPath(photo.id))).status).toBe(200);
    expect((await get(file(photo))).status).toBe(200);
    expect(await auditRows()).toEqual([
      {
        action: 'photo.approve',
        actor_id: reviewer.id,
        target: photo.id,
        detail: JSON.stringify({ status: ['waiting', 'published'], reason: '' }),
      },
    ]);
  });

  it('counts nothing toward the trusted role', async () => {
    const author = await signedIn('new');
    const reviewer = await signedIn('trusted');
    for (let i = 0; i <= testConfig.moderation.editsUntilTrusted; i++)
      await decide(await uploaded(author), 'approve', reviewer);
    const level = env.DB.prepare('SELECT trust_level FROM users WHERE id = ?').bind(author.id);
    expect(await level.first('trust_level')).toBe('new');
    expect((await uploaded(author)).status).toBe('waiting');
  });

  it('rejects a photo that then has no page', async () => {
    const author = await signedIn('new');
    const photo = await uploaded(author);
    await decide(photo, 'reject', await signedIn('trusted'));
    expect((await get(photoPath(photo.id))).status).toBe(404);
    expect((await get(file(photo))).status).toBe(404);
    const own = await get(`/account/photos/${photo.id}`, { visitor: author });
    expect(await own.text()).toContain('decided not to publish');
    const image = await get(`/account/photos/${photo.id}/320.webp`, { visitor: author });
    expect(image.status).toBe(404);
  });

  it('is counted with the edits that wait', async () => {
    await uploaded(await signedIn('new'));
    const moderator = await signedIn('moderator');
    const account = await (await get('/account', { visitor: moderator })).text();
    expect(account).toContain('One photo is waiting for review.');
    const menu = await (await get('/admin', { visitor: moderator })).text();
    expect(menu).toContain('Review queue (1<');
  });

  it('hides a photo everywhere, and shows it again', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const moderator = await signedIn('moderator');
    await get(file(photo));
    await get(photoPath(photo.id));
    expect(await caches.default.match(cacheKeyFor(ORIGIN, file(photo)))).toBeDefined();

    expect((await decide(photo, 'hide', moderator)).status).toBe(303);
    expect(await caches.default.match(cacheKeyFor(ORIGIN, file(photo)))).toBeUndefined();
    for (const width of photo.widths) expect((await get(file(photo, width))).status).toBe(404);
    const removed = await get(photoPath(photo.id));
    expect(removed.status).toBe(200);
    const html = await removed.text();
    expect(html).toContain('This photo was removed');
    expect(html).not.toContain(FIELDS.description);

    const page = await get(`/admin/photos/${photo.id}`, { visitor: moderator });
    expect(await page.text()).toContain('hid the photo.</p><p>Not a place</p>');
    const hidden = await stored(photo.id);
    expect((await decide(hidden, 'show', moderator, { reason: 'It is one' })).status).toBe(303);
    expect((await get(file(photo))).status).toBe(200);
    expect(await (await get(photoPath(photo.id))).text()).toContain(FIELDS.description);
  });

  it('needs the right role, a reason and the token', async () => {
    const waiting = await uploaded(await signedIn('new'));
    const trusted = await signedIn('trusted');
    const moderator = await signedIn('moderator');
    const photo = await uploaded(trusted);
    const newcomer = await signedIn('new', { id: 'u-other' });
    expect((await decide(waiting, 'approve', newcomer)).status).toBe(403);
    expect((await decide(waiting, 'delete', trusted)).status).toBe(403);
    expect((await decide(photo, 'hide', trusted)).status).toBe(403);
    expect((await decide(photo, 'delete', moderator)).status).toBe(403);
    // Actions that do not fit the state, and one that does not exist.
    expect((await decide(photo, 'approve', moderator)).status).toBe(403);
    expect((await decide(photo, 'explode', moderator)).status).toBe(404);

    const empty = await decide(photo, 'hide', moderator, { reason: ' ' });
    expect(empty.status).toBe(422);
    expect(await empty.text()).toContain('Give a reason');
    const forged = await decide(photo, 'hide', { ...moderator, csrf: 'another' });
    expect(forged.status).toBe(403);
    expect(await forged.text()).toContain('Not a place</textarea>');
    const signedOut = await decide(photo, 'hide', null);
    expect(signedOut.status).toBe(401);
    const html = await signedOut.text();
    expect(html).toContain('Not a place</textarea>');
    expect(html).not.toContain(FIELDS.description);
    expect((await get('/admin/photos', { visitor: trusted })).status).toBe(403);
    expect(await auditRows()).toEqual([]);
    expect((await photos().find(photo.id))?.status).toBe('published');
  });

  it('fails if someone else was faster', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const moderator = await signedIn('moderator');
    await decide(photo, 'hide', moderator);
    const late = await decide(photo, 'hide', moderator);
    expect(late.status).toBe(409);
    expect(await late.text()).toContain('Someone else reviewed or changed this photo');
    expect(await auditRows()).toHaveLength(1);

    // The page of someone who only reviews has nothing to show after the decision.
    const waiting = await uploaded(await signedIn('new'));
    await decide(waiting, 'approve', moderator);
    const reviewer = await signedIn('trusted', { id: 'u-reviewer' });
    const second = await decide(waiting, 'reject', reviewer);
    expect(second.status).toBe(409);
    expect(await second.text()).toContain('Someone else decided first');
  });

  it('counts only if the person still has the role at that moment', async () => {
    const photo = await uploaded(await signedIn('new'));
    const reviewer = await signedIn('trusted');
    for (const change of [
      "UPDATE users SET status = 'suspended' WHERE id = 'u-trusted'",
      "UPDATE users SET status = 'active', trust_level = 'new' WHERE id = 'u-trusted'",
    ]) {
      await env.DB.prepare(change).run();
      const by = { actorId: reviewer.id, reason: '', region: null };
      expect(await changePhoto(photoDeps(), photo, 'approve', by)).toEqual({ status: 'refused' });
    }
    expect((await photos().find(photo.id))?.status).toBe('waiting');
    expect(await auditRows()).toEqual([]);
  });

  it('needs a photo in the right state, whoever asks for it', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const moderator = await signedIn('moderator');
    await decide(photo, 'hide', moderator);
    const hidden = await stored(photo.id);
    // A script that forgets to look first.
    const by = { actorId: 'u-trusted', reason: '', region: null };
    expect(await changePhoto(photoDeps(), hidden, 'approve', by)).toEqual({ status: 'conflict' });
    expect(await photos().find(photo.id)).toEqual(hidden);
    expect(await auditRows()).toHaveLength(1);
  });

  it('follows the order that the database allows', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const set = (change: string) =>
      env.DB.prepare(`UPDATE photos SET ${change} WHERE id = ?`).bind(photo.id).run();
    for (const status of ['waiting', 'rejected'])
      await expect(set(`status = '${status}'`), status).rejects.toThrow('cannot go from');
    for (const time of ['NULL', "'2026-01-01T00:00:00.000Z'"])
      await expect(set(`published_at = ${time}`), time).rejects.toThrow('became public stays');
    await set("status = 'hidden'");
    await expect(set("status = 'waiting'")).rejects.toThrow('cannot go from');
    await set("status = 'published'");
  });

  it('never leaves a copy at the edge if it comes while a reader loads the file', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const moderator = await signedIn('moderator');
    const key = `media/${photo.id}/320.webp`;
    let isHidden = false;
    const CONTENT = new Proxy(env.CONTENT, {
      get(target, name) {
        const value: unknown = Reflect.get(target, name);
        if (typeof value !== 'function') return value;
        return async (...args: unknown[]) => {
          const result: unknown = await (value as (...a: unknown[]) => unknown).apply(target, args);
          if (name === 'get' && args[0] === key && !isHidden) {
            isHidden = true;
            expect((await decide(photo, 'hide', moderator)).status).toBe(303);
          }
          return result;
        };
      },
    });
    expect((await get(file(photo), { bindings: { ...env, CONTENT } })).status).toBe(200);
    expect(isHidden).toBe(true);
    expect(await caches.default.match(cacheKeyFor(ORIGIN, file(photo)))).toBeUndefined();
    expect((await get(file(photo))).status).toBe(404);
  });

  it('tries again later if the purge fails, and says so', async () => {
    quiet();
    const photo = await uploaded(await signedIn('trusted'));
    const { id } = await signedIn('moderator');
    const purger = { purgeTags: () => Promise.reject(new Error('no answer')) };
    const by = { actorId: id, reason: 'Not a place', region: null };
    const outcome = await changePhoto(photoDeps({ purger }), photo, 'hide', by);
    const key = `html/media/${photo.id}.html`;
    expect(outcome).toMatchObject({ status: 'changed', waiting: [key] });
    expect(await waitingKeys()).toEqual([key]);
    const purged: string[] = [];
    const working = { purgeTags: async (tags: readonly string[]) => void purged.push(...tags) };
    await renderQueued(photoDeps({ purger: working }), { early: true });
    expect(purged).toEqual(
      expect.arrayContaining(
        [...PHOTO_WIDTHS.map((width) => file(photo, width)), jpegFile(photo)].map(
          (path) => `path:${path}`,
        ),
      ),
    );
    expect(await waitingKeys()).toEqual([]);
  });
});

describe('a photo that an admin deletes', () => {
  it('has no files left, and its row stays with who did it', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const admin = await signedIn('admin');
    const files = [file(photo), jpegFile(photo)];
    for (const path of files) {
      expect((await get(path)).status).toBe(200);
      expect(await caches.default.match(cacheKeyFor(ORIGIN, path))).toBeDefined();
    }
    expect((await decide(photo, 'delete', admin)).status).toBe(303);
    expect(await storedFiles()).toEqual([]);
    for (const path of files) {
      expect(await caches.default.match(cacheKeyFor(ORIGIN, path))).toBeUndefined();
      expect((await get(path)).status).toBe(404);
    }
    expect(await (await get(photoPath(photo.id))).text()).toContain('This photo was removed');
    expect(await photos().find(photo.id)).toMatchObject({
      status: 'deleted',
      uploaderId: 'u-trusted',
    });
    expect(await photos().changes(photo.id)).toMatchObject([
      { action: 'delete', actorName: 'Editor u-admin', reason: 'Not a place' },
    ]);
    // Nothing can bring it back.
    await expect(
      env.DB.prepare("UPDATE photos SET status = 'published' WHERE id = ?").bind(photo.id).run(),
    ).rejects.toThrow('cannot go from this status');
    await expect(env.DB.prepare('DELETE FROM photos').run()).rejects.toThrow('keeps its row');
  });

  it('is gone for readers if R2 fails, and the scheduled job removes the rest', async () => {
    quiet();
    const photo = await uploaded(await signedIn('trusted'));
    const admin = await signedIn('admin');
    const CONTENT = new Proxy(env.CONTENT, {
      get: (target, name) =>
        name === 'delete'
          ? () => Promise.reject(new Error('R2 is down'))
          : (Reflect.get(target, name) as () => unknown).bind(target),
    });
    const bindings = { ...env, CONTENT };
    expect((await decide(photo, 'delete', admin, { bindings })).status).toBe(303);
    expect((await get(file(photo))).status).toBe(404);
    expect((await get(`/admin/photos/${photo.id}/320.webp`, { visitor: admin })).status).toBe(404);
    const page = () => get(`/admin/photos/${photo.id}`, { visitor: admin }).then((r) => r.text());
    expect(await page()).toContain('Some of its files are still stored');

    // Not due yet, then a run that fails, and then one that works.
    const at = (hours: number) => () => new Date(Date.now() + hours * 60 * 60 * 1000);
    expect(await cleanUpPhotos(photoDeps())).toBe(0);
    expect(await storedFiles()).not.toEqual([]);
    expect(await cleanUpPhotos(photoDeps({ bucket: CONTENT, now: at(2) }))).toBe(1);
    expect(await rowsIn('photo_cleanup')).toBe(1);
    expect(await cleanUpPhotos(photoDeps({ now: at(9) }))).toBe(0);
    expect(await storedFiles()).toEqual([]);
    expect(await rowsIn('photo_cleanup')).toBe(0);
    expect(await page()).not.toContain('Some of its files are still stored');
  });
});

describe('a photo that its uploader deletes', () => {
  const remove = (
    { id, version }: Pick<Photo, 'id' | 'version'>,
    visitor: Visitor | null,
    options: RequestOptions = {},
    form: Record<string, string> = {},
  ) =>
    postForm(
      `/account/photos/${id}/delete`,
      { version: String(version), ...form },
      { visitor, ...options },
    );

  it('is gone in every state, and leaves only the record', async () => {
    const author = await signedIn('trusted', { name: 'Dot' });
    const moderator = await signedIn('moderator');
    const steps = {
      waiting: [],
      published: ['approve'],
      rejected: ['reject'],
      hidden: ['approve', 'hide'],
    };
    for (const [status, actions] of Object.entries(steps)) {
      await env.DB.prepare("UPDATE users SET trust_level = 'new' WHERE id = ?")
        .bind(author.id)
        .run();
      const { id } = await uploaded(author, {
        fields: {
          maker: 'other',
          author: 'Sam',
          license: 'Sam said yes',
          sourceUrl: 'https://sam.example/elms',
        },
      });
      let photo = await stored(id);
      for (const action of actions) {
        await decide(photo, action, moderator, { reason: 'A reason' });
        photo = await stored(id);
      }
      expect(photo.status).toBe(status);
      if (status === 'published') await get(file(photo));
      const own = `/account/photos/${id}`;
      expect(await (await get(own, { visitor: author })).text()).toContain(`${own}/delete`);
      const question = await (await get(`${own}/delete`, { visitor: author })).text();
      expect(question).toContain('Delete this photo?');

      const response = await remove(photo, author);
      expect(response.status, status).toBe(303);
      expect(response.headers.get('location')).toBe(own);
      expect(await storedFiles()).toEqual([]);
      expect(await caches.default.match(cacheKeyFor(ORIGIN, file(photo)))).toBeUndefined();
      expect((await get(file(photo))).status).toBe(404);
      expect((await get(photoPath(id))).status).toBe(photo.publishedAt ? 200 : 404);
      if (photo.publishedAt)
        expect(await (await get(photoPath(id))).text()).toContain('This photo was removed');

      expect(await stored(id)).toMatchObject({
        status: 'deleted',
        uploaderId: author.id,
        description: '',
        caption: '',
        author: null,
        license: null,
        licenseUrl: null,
        sourceUrl: null,
        createdAt: photo.createdAt,
        deletedBy: 'uploader',
      });
      expect((await photos().changes(id))[0]).toMatchObject({
        action: 'delete-own',
        actorName: 'Dot',
        reason: '',
      });
      const row = await env.DB.prepare('SELECT * FROM photos WHERE id = ?').bind(id).first();
      expect(JSON.stringify(row)).not.toMatch(/elms|spring|sam/i);
    }
  });

  it('says who deleted it, to the uploader and to moderators', async () => {
    const author = await signedIn('trusted', { name: 'Dot' });
    const [own, other] = [await uploaded(author), await uploaded(author)];
    await remove(own, author);
    const admin = await signedIn('admin');
    await decide(other, 'delete', admin);
    expect((await stored(other.id)).deletedBy).toBe('admin');
    const list = await (await get('/account/photos', { visitor: author })).text();
    expect(list).toContain('Deleted by you');
    expect(list).toContain('Deleted by an admin');
    const all = await (await get('/admin/photos', { visitor: admin })).text();
    expect(all).toContain('Deleted by the uploader');
    const page = await (await get(`/admin/photos/${own.id}`, { visitor: admin })).text();
    expect(page).toContain('Dot deleted their own photo.');
  });

  it('never comes back, whoever tries', async () => {
    const author = await signedIn('trusted');
    const photo = await uploaded(author);
    await remove(photo, author);
    const deleted = await stored(photo.id);
    const admin = await signedIn('admin');
    for (const action of ['approve', 'show', 'hide', 'delete', 'delete-own'])
      expect((await decide(deleted, action, admin)).status, action).not.toBe(303);
    for (const action of ['approve', 'show'] as const) {
      const by = { actorId: admin.id, reason: 'a', region: null };
      expect(await changePhoto(photoDeps(), deleted, action, by)).toEqual({ status: 'conflict' });
    }
    const again = await remove(deleted, author);
    expect(again.headers.get('location')).toBe(`/account/photos/${photo.id}`);
    const question = await get(`/account/photos/${photo.id}/delete`, { visitor: author });
    expect(question.status).toBe(303);
    expect(await stored(photo.id)).toEqual(deleted);
  });

  it('is deleted only by its uploader, with the token', async () => {
    const author = await signedIn('trusted');
    const photo = await uploaded(author);
    const admin = await signedIn('admin');
    const path = `/account/photos/${photo.id}/delete`;
    expect((await get(path, { visitor: admin })).status).toBe(404);
    expect((await remove(photo, admin)).status).toBe(404);
    expect((await get(path)).headers.get('location')).toMatch(/^\/login\?next=/);
    expect((await remove(photo, null)).status).toBe(401);
    expect((await remove(photo, author, {}, { csrf: 'another' })).status).toBe(403);
    const elsewhere = { originHeader: 'https://evil.example' };
    expect((await remove(photo, author, elsewhere)).status).toBe(403);
    // The database looks too.
    const as = (actorId: string) =>
      changePhoto(photoDeps(), photo, 'delete-own', { actorId, reason: '', region: null });
    expect(await as(admin.id)).toEqual({ status: 'refused' });
    await env.DB.prepare("UPDATE users SET status = 'suspended' WHERE id = ?")
      .bind(author.id)
      .run();
    expect(await as(author.id)).toEqual({ status: 'refused' });
    expect((await stored(photo.id)).status).toBe('published');
    expect(await auditRows()).toEqual([]);
  });

  it('needs one more press if a moderator hid it meanwhile', async () => {
    const author = await signedIn('trusted');
    const photo = await uploaded(author);
    await decide(photo, 'hide', await signedIn('moderator'));
    const late = await remove(photo, author);
    expect(late.status).toBe(409);
    const html = await late.text();
    expect(html).toContain('Someone reviewed or changed this photo');
    const version = /name="version" value="(\d+)"/.exec(html)?.[1] ?? '';
    expect((await remove(photo, author, {}, { version })).status).toBe(303);
    expect((await stored(photo.id)).status).toBe('deleted');
  });

  it('goes with a second press if the decision comes during the request', async () => {
    const author = await signedIn('trusted');
    const photo = await uploaded(author);
    const moderator = await signedIn('moderator');
    // The last thing that the request reads before its transaction is the photo.
    let isHidden = false;
    const DB = {
      prepare: (sql: string) => env.DB.prepare(sql),
      batch: async (statements: D1PreparedStatement[]) => {
        if (!isHidden) {
          isHidden = true;
          expect((await decide(photo, 'hide', moderator)).status).toBe(303);
        }
        return env.DB.batch(statements);
      },
    } as unknown as D1Database;
    const late = await remove(photo, author, { bindings: { ...env, DB } });
    expect(isHidden).toBe(true);
    expect(late.status).toBe(409);
    const version = /name="version" value="(\d+)"/.exec(await late.text())?.[1] ?? '';
    expect((await remove(photo, author, {}, { version })).status).toBe(303);
  });

  it('is gone for readers if R2 fails, and says that files remain', async () => {
    quiet();
    const author = await signedIn('trusted');
    const photo = await uploaded(author);
    const CONTENT = new Proxy(env.CONTENT, {
      get: (target, name) =>
        name === 'delete'
          ? () => Promise.reject(new Error('R2 is down'))
          : (Reflect.get(target, name) as () => unknown).bind(target),
    });
    expect((await remove(photo, author, { bindings: { ...env, CONTENT } })).status).toBe(303);
    expect((await get(file(photo))).status).toBe(404);
    const page = () => get(`/account/photos/${photo.id}`, { visitor: author });
    expect(await (await page()).text()).toContain('Some of its files are still stored');
    const now = () => new Date(Date.now() + 2 * 60 * 60 * 1000);
    expect(await cleanUpPhotos(photoDeps({ now }))).toBe(0);
    expect(await storedFiles()).toEqual([]);
    expect(await (await page()).text()).not.toContain('Some of its files are still stored');
  });
});

describe('the scheduled job', () => {
  it('removes the files of an upload that stopped halfway', async () => {
    const deps = photoDeps();
    const id = 'a'.repeat(32);
    await deps.photos.expectFiles(id, new Date(Date.now() - 2 * 60 * 60 * 1000));
    await env.CONTENT.put(`media/${id}/320.webp`, 'x');
    await env.CONTENT.put(`media/${id}/1200.jpg`, 'x');
    await env.CONTENT.put(`media-originals/${id}`, 'x');
    const kept = await uploaded(await signedIn('trusted'));
    const { scheduled } = worker;
    await scheduled?.({} as ScheduledController, env, {} as ExecutionContext);
    const files = await storedFiles();
    expect(files.filter((key) => key.includes(id))).toEqual([]);
    expect(files.sort()).toEqual([`media-originals/${kept.id}`, ...madeFiles(kept)].sort());
    expect(await rowsIn('photo_cleanup')).toBe(0);
  });

  it('refuses the row of an upload whose files it already took', async () => {
    quiet();
    await signedIn('trusted');
    const cleaned = cleanPhoto(await picture());
    if (!cleaned.ok) throw new Error(cleaned.problem);
    const deps = photoDeps();
    const stop = pauseBefore(deps.photos, 'insert');
    const details = {
      description: 'A',
      caption: '',
      author: null,
      license: null,
      licenseUrl: null,
    };
    const work = storePhoto(deps, images(), cleaned.photo, details, {
      id: 'u-trusted',
      trustLevel: 'trusted',
      publishedEditCount: 0,
      status: 'active',
    });
    await stop.reachedBy(work);
    const later = new Date(Date.now() + 2 * 60 * 60 * 1000);
    await photos().takeCleanups(10, later);
    stop.resume();
    await expect(work).rejects.toThrow('took too long');
    expect(await rowsIn('photos')).toBe(0);
  });
});

describe('sizes that are made again', () => {
  it('replace the old ones, and a page from before still shows the photo', async () => {
    const photo = await uploaded(await signedIn('trusted'), {
      file: await picture('image/jpeg', 1000, 500),
    });
    // As if the list of sizes had only these two when the photo came.
    await env.DB.prepare("UPDATE photos SET widths = '[320,1600]'").run();
    await env.CONTENT.delete(`media/${photo.id}/800.webp`);
    await env.CONTENT.put(`media/${photo.id}/500.webp`, 'x');
    const read = vi.spyOn(env.CONTENT, 'get');
    const redirect = await get(file(photo, 800));
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get('location')).toBe(file(photo, 1600));
    expect(redirect.headers.get('cache-control')).toBe('no-store');

    expect(await remakePhotoSizes(photoDeps(), images(), photo.id)).toBe(true);
    expect((await photos().find(photo.id))?.widths).toEqual([320, 800, 1600]);
    expect((await get(file(photo, 800))).status).toBe(200);
    expect(await (await get(photoPath(photo.id))).text()).toContain(file(photo, 800));
    expect(await storedFiles()).not.toContain(`media/${photo.id}/500.webp`);
  });

  it('add the JPEG file to a photo without one, whose pages work until then', async () => {
    const visitor = await signedIn('trusted');
    const photo = await uploaded(visitor);
    const key = `media/${photo.id}/1200.jpg`;
    await env.CONTENT.delete(key);
    const instead = await get(jpegFile(photo));
    expect(instead.status).toBe(302);
    expect(instead.headers.get('location')).toBe(file(photo, 800));
    expect(instead.headers.get('cache-control')).toBe('no-store');
    const own = await get(`/account/photos/${photo.id}/1200.jpg`, { visitor });
    expect(own.status).toBe(200);
    expect(own.headers.get('content-type')).toBe('image/webp');

    expect(await remakePhotoSizes(photoDeps(), images(), photo.id)).toBe(true);
    expect(await storedFiles()).toContain(key);
    expect((await get(jpegFile(photo))).headers.get('content-type')).toBe('image/jpeg');
    // The scheduled job keeps it too.
    await photoDeps().photos.expectFiles(photo.id, new Date(Date.now() - 2 * 60 * 60 * 1000));
    await cleanUpPhotos(photoDeps());
    expect(await storedFiles()).toContain(key);
  });

  it('are not made for a photo that is deleted, also if that happens meanwhile', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const admin = await signedIn('admin');
    const deps = photoDeps();
    const stop = pauseBefore(deps.photos, 'setWidths');
    const work = remakePhotoSizes(deps, images(), photo.id);
    await stop.reachedBy(work);
    await decide(photo, 'delete', admin);
    stop.resume();
    expect(await work).toBe(false);
    expect(await storedFiles()).toEqual([]);
    expect(await remakePhotoSizes(photoDeps(), images(), photo.id)).toBe(false);
  });
});

describe('sizes that are made again at a bad moment', () => {
  it('queue nothing if the job took the files', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const claim = await photos().claimFiles(photo.id, new Date());
    if (!claim) throw new Error('There is a note already');
    await env.DB.prepare('UPDATE photo_cleanup SET attempts = 1').run();
    const { queue, repo } = photoDeps();
    const target = {
      key: `html${photoPath(photo.id)}.html`,
      target: { kind: 'photo', id: photo.id },
    };
    const renders = {
      plannedAt: await repo.siteVersion(),
      targets: [target as QueuedTarget],
      heldUntil: 1,
      later: [],
    };
    expect(await photos().setWidths(photo, claim, [320], queue, renders)).toBeNull();
    expect((await photos().find(photo.id))?.widths).toEqual(photo.widths);
    expect(await waitingKeys()).toEqual([]);
  });

  /** A photo from the time when the list had only one size. */
  async function oldPhoto(visitor: Visitor): Promise<Photo> {
    const photo = await uploaded(visitor);
    expect(photo.widths).toEqual([320, 800]);
    await env.DB.prepare("UPDATE photos SET widths = '[320]' WHERE id = ?").bind(photo.id).run();
    await env.CONTENT.delete(`media/${photo.id}/800.webp`);
    return photo;
  }

  async function expectFilesOfRow({ id }: Photo) {
    const { widths = [] } = (await photos().find(id)) ?? {};
    const files = await storedFiles();
    expect(files).toEqual(expect.arrayContaining(widths.map((w) => `media/${id}/${w}.webp`)));
    return widths;
  }

  const hoursLater = (hours: number) => () => new Date(Date.now() + hours * 60 * 60 * 1000);

  it('keep their files if the scheduled job looked at the photo just before', async () => {
    const photo = await oldPhoto(await signedIn('trusted'));
    const job = photoDeps({ now: hoursLater(2) });
    await job.photos.expectFiles(photo.id, new Date());
    const stop = pauseAfter(job.photos, 'find');
    const cleaning = cleanUpPhotos(job);
    await stop.reachedBy(cleaning);
    await remakePhotoSizes(photoDeps(), images(), photo.id).catch(() => null);
    stop.resume();
    expect(await cleaning).toBe(0);
    await expectFilesOfRow(photo);

    expect(await remakePhotoSizes(photoDeps(), images(), photo.id)).toBe(true);
    expect(await expectFilesOfRow(photo)).toEqual([320, 800]);
    expect(await rowsIn('photo_cleanup')).toBe(0);
  });

  it('keep their files if the scheduled job comes before the row changes', async () => {
    const photo = await oldPhoto(await signedIn('trusted'));
    const deps = photoDeps();
    const stop = pauseBefore(deps.photos, 'setWidths');
    const work = remakePhotoSizes(deps, images(), photo.id);
    await stop.reachedBy(work);
    expect(await cleanUpPhotos(photoDeps({ now: hoursLater(2) }))).toBe(0);
    stop.resume();
    await work.catch(() => null);
    await expectFilesOfRow(photo);
    // Another file can have come after the job, so it looks again.
    await cleanUpPhotos(photoDeps({ now: hoursLater(2) }));
    expect(await rowsIn('photo_cleanup')).toBe(0);
    expect(await storedFiles()).toEqual([
      `media-originals/${photo.id}`,
      `media/${photo.id}/1200.jpg`,
      `media/${photo.id}/320.webp`,
    ]);
    expect(await remakePhotoSizes(photoDeps(), images(), photo.id)).toBe(true);
    expect(await expectFilesOfRow(photo)).toEqual([320, 800]);
  });

  it('are on the page of a photo that someone approves meanwhile', async () => {
    const photo = await oldPhoto(await signedIn('new'));
    const deps = photoDeps();
    const stop = pauseBefore(deps.photos, 'setWidths');
    const work = remakePhotoSizes(deps, images(), photo.id);
    await stop.reachedBy(work);
    expect((await decide(photo, 'approve', await signedIn('moderator'))).status).toBe(303);
    const page = async () => asText(await fileBytes(`html/media/${photo.id}.html`));
    expect(await page()).not.toContain(file(photo, 800));
    stop.resume();
    expect(await work).toBe(true);
    expect(await page()).toContain(file(photo, 800));
    expect((await get(file(photo, 800))).status).toBe(200);
  });
});

describe('the pages of photos', () => {
  it('show a new display name, but not on the photos of someone else', async () => {
    const visitor = await signedIn('trusted', { name: 'Dot' });
    const own = await uploaded(visitor);
    const other = await uploaded(visitor, {
      fields: { maker: 'other', author: 'Dot', license: 'Another Dot said yes' },
    });
    await postForm('/account/name', { display_name: 'Dorothy' }, { visitor });
    expect(await (await get(photoPath(own.id))).text()).toContain('<h1>Photo by Dorothy</h1>');
    expect(await (await get(photoPath(other.id))).text()).toContain('<h1>By Dot</h1>');
  });

  it('come back after a full rebuild, also for removed photos', async () => {
    const shown = await uploaded(await signedIn('trusted'));
    const hidden = await uploaded(await signedIn('trusted', { id: 'u-two' }));
    await decide(hidden, 'hide', await signedIn('moderator'));
    const waiting = await uploaded(await signedIn('new'));
    const key = ({ id }: Photo) => `html/media/${id}.html`;
    await env.CONTENT.delete([key(shown), key(hidden)]);
    const keys = await rebuildAll(photoDeps());
    expect(keys).toEqual(expect.arrayContaining([key(shown), key(hidden)]));
    expect(keys).not.toContain(key(waiting));
  });

  it('list the photos of each person, a part at a time', async () => {
    const visitor = await signedIn('trusted');
    const photo = await uploaded(visitor);
    await env.DB.prepare(
      `WITH RECURSIVE n (value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < 35)
       INSERT INTO photos (id, uploader_id, description, caption, width, height, widths, type,
         bytes, status, created_at)
       SELECT printf('%032x', value), 'u-trusted', 'Old photo', '', 40, 30, '[320]', 'image/png',
         1, 'waiting', '2026-01-01T00:00:00.000Z' FROM n`,
    ).run();
    const list = async (path: string, who = visitor) =>
      (await (await get(path, { visitor: who })).text()).match(/class="photo-list-picture"/g)
        ?.length ?? 0;
    expect(await list('/account')).toBe(4);
    expect(await list('/account/photos')).toBe(30);
    expect(await list('/account/photos?page=2')).toBe(6);
    const other = await signedIn('moderator');
    expect(await list('/account/photos', other)).toBe(0);
    expect(await list('/admin/photos?page=2', other)).toBe(6);
    const first = await (await get('/account/photos', { visitor })).text();
    expect(first).toContain(`/account/photos/${photo.id}`);
  });

  it('answer a browser that has the file already, and one that only asks', async () => {
    const photo = await uploaded(await signedIn('trusted'));
    const response = await get(file(photo));
    const etag = response.headers.get('etag') ?? '';
    const ask = (init: RequestInit) => call(new Request(`${ORIGIN}${file(photo)}`, init));
    const again = await ask({ headers: { 'if-none-match': etag } });
    expect(again.status).toBe(304);
    const head = await ask({ method: 'HEAD' });
    expect(head.status).toBe(200);
    expect((await head.arrayBuffer()).byteLength).toBe(0);
  });
});
