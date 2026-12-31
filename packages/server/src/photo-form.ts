import type { PhotoFormFields, PhotoProblem } from '@local-gazetteer/core';
import { MAX_PHOTO_BYTES, PHOTO_TYPE_BYTES, photoTypeProblem } from '@local-gazetteer/core';
import type { AppCtx } from './session.js';

/**
 * Reads the form for a new photo (decision 0024). The file is the last field, so everything else
 * is known before the file is read. The route can then refuse the upload without keeping any of the
 * file, and it always has the text to give back. `Request.formData()` reads the whole body first,
 * and it needs the memory for the file twice.
 */

/** The most that the text fields can take. Their limits in core are far lower. */
const MAX_TEXT_BYTES = 64 * 1024;

/**
 * The longest form whose rest is still read after a refusal, for someone who may upload. Cloudflare
 * takes no longer request on most plans.
 */
export const MAX_DISCARDED_BYTES = 100_000_000;
/** The same for anyone else: a photo of the right size, so that they get their text back. */
const MAX_DISCARDED_FROM_STRANGERS = MAX_PHOTO_BYTES + MAX_TEXT_BYTES;

/** The name of the field with the file. */
const FILE_FIELD = 'photo';

export interface PhotoForm {
  fields: PhotoFormFields;
  csrf: string;
  file: PhotoUpload;
  /**
   * Reads what is left of the form and forgets it, a little at a time. A browser that still sends
   * its file when the answer comes can lose the answer, and the person's text with it. So every
   * refusal waits for this. It does nothing for a form that is longer than `limit` or does not say
   * how long it is, because no browser sends that. After `read`, nothing is left.
   */
  discardRest: (limit?: number) => Promise<void>;
}

/** The file, or why it is none. */
export type ReadPhoto = { ok: true; bytes: Uint8Array } | { ok: false; problem: PhotoProblem };

export type PhotoUpload =
  /** Not a form with a file at its end, or nobody chose a file. */
  | { status: 'missing' }
  /** The request does not say how long it is. Browsers always do. */
  | { status: 'no-length' }
  | { status: 'too-large' }
  /** `read` can be called once. It stops after the first bytes if they belong to no photo. */
  | { status: 'ready'; read: () => Promise<ReadPhoto> };

/** The form of this request. It is read once, so the error page can have the text too. */
export function photoFormOf(c: AppCtx): Promise<PhotoForm> {
  const known = c.get('photoForm');
  if (known) return known;
  const form = readPhotoForm(c.req.raw);
  c.set('photoForm', form);
  return form;
}

export async function readPhotoForm(request: Request): Promise<PhotoForm> {
  const boundary = boundaryOf(request.headers.get('content-type') ?? '');
  const reader = request.body?.getReader();
  const length = Number(request.headers.get('content-length') ?? NaN);
  const discardRest = async (limit = MAX_DISCARDED_FROM_STRANGERS) => {
    if (!reader || !(length > 0 && length <= limit)) return;
    try {
      for (let left = limit; left > 0;) {
        const { done, value } = await reader.read();
        if (done) return;
        left -= value.length;
      }
    } catch {
      // The browser went away, so nobody waits for the answer.
    }
  };
  const toForm = (fields: ReadonlyMap<string, string>, file: PhotoUpload): PhotoForm => ({
    ...formFields(fields),
    file,
    discardRest,
  });
  if (!boundary || !reader) return toForm(new Map(), { status: 'missing' });

  // Reads on until the headers of the file are there. Only those of the file are followed by data
  // of any length. A piece that does not fit into `head` any more belongs to the file.
  const head = new Uint8Array(MAX_TEXT_BYTES);
  let filled = 0;
  let rest = new Uint8Array(0) as Uint8Array;
  let parsed: ParsedFields = { fields: new Map(), fileStart: null, isDone: false };
  // Looks again only after the form has doubled, so many small pieces cost no more than a few.
  let nextLook = 1024;
  while (!parsed.isDone && filled < head.length) {
    const { done, value } = await reader.read();
    if (value) {
      const fitting = value.subarray(0, head.length - filled);
      head.set(fitting, filled);
      filled += fitting.length;
      rest = value.subarray(fitting.length);
    }
    if (!done && filled < Math.min(nextLook, head.length)) continue;
    parsed = parseFields(head.subarray(0, filled), boundary);
    nextLook = filled * 2;
    if (done) break;
  }
  const { fields, fileStart } = parsed;
  if (fileStart === null) return toForm(fields, { status: 'missing' });

  const end = encoder.encode(`\r\n--${boundary}--`);
  if (!Number.isSafeInteger(length) || length <= 0) return toForm(fields, { status: 'no-length' });
  const size = length - fileStart;
  // The last line of the form can end with a line break.
  if (size > MAX_PHOTO_BYTES + end.length + 2) return toForm(fields, { status: 'too-large' });
  // A browser sends an empty file if nobody chose one.
  if (size <= end.length + 2) return toForm(fields, { status: 'missing' });

  const read = async (): Promise<ReadPhoto> => {
    const broken: ReadPhoto = { ok: false, problem: 'damaged' };
    // What arrived up to now, until it says which type the file has. Only then is there memory for
    // all of it, because the length is only what the sender says.
    const parts = [head.slice(fileStart, filled), rest];
    rest = new Uint8Array(0);
    let at = parts.reduce((sum, part) => sum + part.length, 0);
    while (at < PHOTO_TYPE_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      at += value.length;
    }
    const problem = photoTypeProblem(startOf(parts, Math.min(at, PHOTO_TYPE_BYTES)));
    if (problem) return { ok: false, problem };
    if (at > size) return broken;

    const body = startOf(parts, size);
    parts.length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > size) return broken;
      body.set(value, at);
      at += value.length;
    }
    const last = body[at - 1] === 0x0a && body[at - 2] === 0x0d ? at - 2 : at;
    const fileEnd = last - end.length;
    if (fileEnd <= 0 || !end.every((byte, i) => body[fileEnd + i] === byte)) return broken;
    return { ok: true, bytes: body.subarray(0, fileEnd) };
  };
  return toForm(fields, { status: 'ready', read });
}

const encoder = new TextEncoder();

/** An array of this length that starts with the parts, as far as they fit. */
function startOf(parts: readonly Uint8Array[], length: number): Uint8Array {
  const start = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    const fitting = part.subarray(0, length - at);
    start.set(fitting, at);
    at += fitting.length;
  }
  return start;
}

function formFields(fields: ReadonlyMap<string, string>): Pick<PhotoForm, 'fields' | 'csrf'> {
  const text = (name: string) => fields.get(name) ?? '';
  return {
    fields: {
      description: text('description'),
      caption: text('caption'),
      maker: text('maker'),
      author: text('author'),
      license: text('license'),
      sourceUrl: text('sourceUrl'),
    },
    csrf: text('csrf'),
  };
}

function boundaryOf(contentType: string): string | null {
  if (!/^multipart\/form-data\s*;/i.test(contentType)) return null;
  const match = /;\s*boundary=(?:"([^"]{1,70})"|([^\s;"]{1,70}))/i.exec(contentType);
  return match?.[1] ?? match?.[2] ?? null;
}

interface ParsedFields {
  fields: Map<string, string>;
  /** Where the data of the file starts. */
  fileStart: number | null;
  /** True if nothing that comes later can change the result. */
  isDone: boolean;
}

/** The text fields at the start of a form, as far as it has arrived. */
function parseFields(head: Uint8Array, boundary: string): ParsedFields {
  const fields = new Map<string, string>();
  // One character for each byte, so that places in the text are places in the form.
  const text = latin1(head);
  const delimiter = `--${boundary}`;
  const result = (isDone: boolean, fileStart: number | null = null) => ({
    fields,
    fileStart,
    isDone,
  });
  if (!text.startsWith(delimiter)) return result(text.length >= delimiter.length);
  let at = delimiter.length;
  for (;;) {
    const next = text.slice(at, at + 2);
    if (next.length < 2) return result(false);
    // Two dashes end the form. Anything else than a line break is no form.
    if (next !== '\r\n') return result(true);
    const headersEnd = text.indexOf('\r\n\r\n', at);
    if (headersEnd < 0) return result(false);
    const name = /\bname="([^"\r\n]*)"/i.exec(text.slice(at, headersEnd))?.[1];
    const dataStart = headersEnd + 4;
    if (name === FILE_FIELD) return result(true, dataStart);
    const dataEnd = text.indexOf(`\r\n${delimiter}`, dataStart);
    if (dataEnd < 0) return result(false);
    if (name !== undefined)
      fields.set(name, new TextDecoder().decode(head.subarray(dataStart, dataEnd)));
    at = dataEnd + 2 + delimiter.length;
  }
}

/** `TextDecoder` has no such encoding: its "latin1" is another one, but also has one per byte. */
const latin1 = (bytes: Uint8Array) => new TextDecoder('windows-1252').decode(bytes);
