import type { Photo } from '@local-gazetteer/core';
import { join, text } from '@local-gazetteer/core/testing';
import { env } from 'cloudflare:workers';
import { D1PhotoRepository, D1RenderQueue } from '../src/index.js';
import type { PhotoStoreDeps } from '../src/index.js';
import { ORIGIN, makeDeps } from './helpers.js';
import type { RequestOptions, Visitor } from './http.js';
import { call } from './http.js';

/** A real picture: red on the left, blue on the right, and green along the top. */
export async function picture(
  format: ImageOutputOptions['format'] = 'image/jpeg',
  width = 600,
  height = 400,
): Promise<Uint8Array> {
  const drawing = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="50%" height="100%" fill="#f00"/><rect x="50%" width="50%" height="100%" fill="#00f"/>
    <rect width="100%" height="25%" fill="#0f0"/></svg>`;
  const output = await images()
    .input(new Response(drawing).body as ReadableStream<Uint8Array>)
    .output({ format });
  return new Uint8Array(await output.response().arrayBuffer());
}

/** The binding with a change to what goes in or what comes out. */
export function changedImages(change: {
  before?: (file: Uint8Array) => Uint8Array;
  after?: (file: Uint8Array) => Uint8Array;
  onOutput?: (format: ImageOutputOptions, transform: ImageTransform) => void;
}): ImagesBinding {
  const { before = (file) => file, after = (file) => file, onOutput } = change;
  const bytesOf = async (stream: BodyInit) =>
    new Uint8Array(await new Response(stream).arrayBuffer());
  return {
    input: (stream: ReadableStream<Uint8Array>) => {
      let options: ImageTransform = {};
      const chain = {
        transform: (transform: ImageTransform) => {
          options = transform;
          return chain;
        },
        output: async (format: ImageOutputOptions) => {
          onOutput?.(format, options);
          const input = new Response(before(await bytesOf(stream)));
          const output = await images()
            .input(input.body as ReadableStream<Uint8Array>)
            .transform(options)
            .output(format);
          const made = after(await bytesOf(output.image()));
          return { image: () => new Response(made).body };
        },
      };
      return chain;
    },
  } as unknown as ImagesBinding;
}

export function images(): ImagesBinding {
  if (!env.IMAGES) throw new Error('The tests need the Images binding');
  return env.IMAGES;
}

export type UploadFields = Partial<
  Record<'csrf' | 'description' | 'caption' | 'maker' | 'author' | 'license' | 'sourceUrl', string>
>;

export const FIELDS: UploadFields = {
  description: 'A park with old elms',
  caption: 'Early spring',
  maker: 'own',
  author: '',
  license: '',
  sourceUrl: '',
};

const BOUNDARY = '----WebKitFormBoundaryAnytown';
export const FORM_TYPE = `multipart/form-data; boundary=${BOUNDARY}`;

/** The body of a form, as a browser sends it. The file is the last field. */
export function formBody(
  fields: Record<string, string>,
  file: Uint8Array | null,
  fileName = 'IMG_0001.jpg',
): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const parts = Object.entries(fields).map(([name, value]) =>
    encoder.encode(
      `--${BOUNDARY}\r\ncontent-disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    ),
  );
  const start = `--${BOUNDARY}\r\nContent-Disposition: form-data; name="photo"; filename="${fileName}"\r\nContent-Type: image/jpeg\r\n\r\n`;
  const last = file ? [encoder.encode(start), file, text('\r\n')] : [];
  return join(...parts, ...last, text(`--${BOUNDARY}--\r\n`));
}

export interface UploadOptions extends RequestOptions {
  fields?: UploadFields;
  fileName?: string;
  /** The body to send instead of the one that `file` and `fields` make. */
  body?: BodyInit;
  headers?: Record<string, string | null>;
}

export function upload(
  visitor: Visitor | null,
  file: Uint8Array | null,
  options: UploadOptions = {},
): Promise<Response> {
  const body = formBody(
    { csrf: visitor?.csrf ?? '', ...FIELDS, ...options.fields },
    file,
    options.fileName,
  );
  const headers = new Headers({
    origin: ORIGIN,
    'content-type': FORM_TYPE,
    'content-length': String(body.length),
  });
  if (visitor) headers.set('cookie', visitor.cookie);
  for (const [name, value] of Object.entries(options.headers ?? {}))
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  return call(
    new Request(`${ORIGIN}/account/photos/new`, {
      method: 'POST',
      headers,
      body: options.body ?? body,
    }),
    options.bindings,
    options.handler,
  );
}

/** Uploads a photo that has to work, and returns it. */
export async function uploaded(
  visitor: Visitor,
  options: UploadOptions & { file?: Uint8Array } = {},
): Promise<Photo> {
  const response = await upload(visitor, options.file ?? (await picture()), options);
  const id = /^\/account\/photos\/([0-9a-f]{32})$/.exec(
    response.headers.get('location') ?? '',
  )?.[1];
  const photo = id && (await photos().find(id));
  if (!photo) throw new Error(`The upload failed: ${response.status} ${await response.text()}`);
  return photo;
}

export const photos = () => new D1PhotoRepository(env.DB);

export function photoDeps(overrides: Partial<PhotoStoreDeps> = {}): PhotoStoreDeps {
  return {
    ...makeDeps({ newId: () => crypto.randomUUID(), now: () => new Date() }),
    photos: photos(),
    queue: new D1RenderQueue(env.DB),
    bucket: env.CONTENT,
    ...overrides,
  };
}

/** The keys of all files of photos in R2. */
export async function storedFiles(): Promise<string[]> {
  const { objects } = await env.CONTENT.list({ prefix: 'media' });
  return objects.map((object) => object.key);
}

export const rowsIn = async (table: 'photos' | 'photo_cleanup') =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>('n')) ?? 0;

export async function fileBytes(key: string): Promise<Uint8Array> {
  const object = await env.CONTENT.get(key);
  if (!object) throw new Error(`There is no ${key}`);
  return new Uint8Array(await object.arrayBuffer());
}

/**
 * The color at a place in a picture, in parts of its width and height. It reads a PNG that the
 * binding makes, so this sees what a reader sees, whatever the file says about which way is up.
 */
export async function colorAt(file: Uint8Array, x: number, y: number): Promise<string> {
  const output = await images()
    .input(new Response(file).body as ReadableStream<Uint8Array>)
    .transform({ width: 64 })
    .output({ format: 'image/png' });
  const png = new Uint8Array(await output.response().arrayBuffer());
  const view = new DataView(png.buffer);
  const [width, height] = [view.getUint32(16), view.getUint32(20)];
  const channels = png[25] === 6 ? 4 : 3;
  const data: Uint8Array[] = [];
  for (let at = 8; at < png.length; at += 12 + view.getUint32(at))
    if (String.fromCharCode(...png.subarray(at + 4, at + 8)) === 'IDAT')
      data.push(png.subarray(at + 8, at + 8 + view.getUint32(at)));
  const inflated = new Response(join(...data)).body?.pipeThrough(
    new DecompressionStream('deflate'),
  );
  const lines = new Uint8Array(await new Response(inflated).arrayBuffer());
  const stride = width * channels;
  const pixels = new Uint8Array(stride * height);
  for (let row = 0; row < height; row++) {
    const filter = lines[row * (stride + 1)] ?? 0;
    for (let i = 0; i < stride; i++) {
      const at = row * stride + i;
      const left = i >= channels ? (pixels[at - channels] ?? 0) : 0;
      const up = row ? (pixels[at - stride] ?? 0) : 0;
      const corner = row && i >= channels ? (pixels[at - stride - channels] ?? 0) : 0;
      const guess = [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter] ?? 0;
      pixels[at] = (lines[row * (stride + 1) + 1 + i] ?? 0) + guess;
    }
  }
  const at = Math.floor(y * height) * stride + Math.floor(x * width) * channels;
  const [red = 0, green = 0, blue = 0] = pixels.subarray(at, at + 3);
  if (red > 180 && green < 80 && blue < 80) return 'red';
  if (green > 180 && red < 80 && blue < 80) return 'green';
  if (blue > 180 && red < 80 && green < 80) return 'blue';
  return `${red} ${green} ${blue}`;
}

function paeth(left: number, up: number, corner: number): number {
  const guess = left + up - corner;
  const [a, b, c] = [left, up, corner].map((n) => Math.abs(guess - n)) as [number, number, number];
  return a <= b && a <= c ? left : b <= c ? up : corner;
}
