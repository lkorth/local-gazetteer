import { env } from 'cloudflare:workers';
import type { TrustLevel } from '@local-gazetteer/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  D1AccountRepository,
  D1PageProtection,
  D1PageRepository,
  D1QuestionRepository,
  approveCombinedEdit,
  askQuestion,
  submitRevision,
} from '../src/index.js';
import { conflictsIn, formIn } from './editor-form.js';
import {
  ORIGIN,
  admin,
  makeDeps,
  pauseBefore,
  pauseNext,
  readVersion,
  revision,
  source,
} from './helpers.js';
import type { Visitor } from './http.js';
import { call, get, postForm, signedIn } from './http.js';

// An edit that waits for review while the page moves on (decision 0035).

afterEach(() => vi.restoreAllMocks());

const SLUG = 'elm-park';
const repo = () => new D1PageRepository(env.DB);
const request = () => makeDeps({ newId: () => crypto.randomUUID() });
const text = (...paragraphs: string[]) => paragraphs.join('\n\n');
const topic = (body: string) => source({ title: 'Elm Park', type: 'topic' }, body);

const START = text('Green.', 'Old.', 'Quiet.');
const THEIRS = text('Green and wide.', 'Old.', 'Quiet.');
const EDIT = text('Green.', 'Old.', 'Quiet at night.');
const BOTH = text('Green and wide.', 'Old.', 'Quiet at night.');

async function publish(body: string) {
  const result = await submitRevision(request(), revision(SLUG, topic(body)));
  if (!result.ok) throw new Error(result.errors.join());
  return result.revisionId;
}

async function suggest(
  author: string,
  body: string,
  { trustLevel = 'new' as TrustLevel, questionIds = [] as string[] } = {},
) {
  const result = await submitRevision(
    request(),
    revision(SLUG, topic(body), {
      summary: 'About the night',
      author: { id: author, trustLevel, publishedEditCount: 0, status: 'active' },
      questionIds,
    }),
  );
  if (!result.ok || result.status !== 'pending') throw new Error('The edit doesn’t wait');
  return result.revisionId;
}

const page = async (path: string, visitor: Visitor | null) => (await get(path, { visitor })).text();
const queue = (visitor: Visitor) => page('/admin/review', visitor);
const current = async () => (await repo().getPage(SLUG))!.currentRevisionId;
const live = async () => (await readVersion(await current())).source.split('---\n\n')[1];
const inQueue = async () =>
  (await repo().pendingRevisions(10, { withoutProtected: false })).map(({ id }) => id);
const audit = async () =>
  (
    await env.DB.prepare(
      "SELECT action, target, actor_id FROM audit_log WHERE action LIKE 'revision.%' ORDER BY rowid",
    ).all()
  ).results;

/** What the form of an edit in the queue sends. */
function formOf(html: string, id: string) {
  const form = html.split(`action="/admin/review/${id}"`)[1]?.split('</form>')[0] ?? '';
  const value = (name: string) => new RegExp(`name="${name}" value="([^"]*)"`).exec(form)?.[1];
  return {
    canApprove: form.includes('value="approve"'),
    fields: {
      current_revision_id: value('current_revision_id') ?? '',
      result_hash: value('result_hash') ?? '',
    },
  };
}

async function decide(
  visitor: Visitor,
  id: string,
  fields: Record<string, string>,
  action = 'approve',
) {
  const response = await postForm(`/admin/review/${id}`, { ...fields, action }, { visitor });
  return { status: response.status, html: await response.text() };
}

/** The edit of Kim, whose page changed since. */
async function prepare({ theirs = THEIRS, edit = EDIT } = {}) {
  const first = await publish(START);
  const kim = await signedIn('new', { id: 'u-kim', name: 'Kim' });
  const waiting = await suggest(kim.id, edit);
  const second = await publish(theirs);
  const reviewer = await signedIn('trusted', { id: 'u-reviewer', name: 'Robin' });
  return { first, kim, waiting, second, reviewer };
}

async function protect() {
  const protection = new D1PageProtection(env.DB);
  const outcome = await protection.change((await protection.find(SLUG))!, true, {
    actorId: 'system',
    reason: 'A test',
    region: null,
    now: new Date(),
    newId: () => crypto.randomUUID(),
  });
  expect(outcome).toBe('changed');
}

const setRole = (id: string, level: TrustLevel) =>
  env.DB.prepare('UPDATE users SET trust_level = ? WHERE id = ?').bind(level, id).run();
const suspend = (id: string) =>
  env.DB.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").bind(id).run();

/** Everything is as it was before the decision. */
async function expectNothingDone(waiting: string, currentId: string) {
  expect(await current()).toBe(currentId);
  expect(await inQueue()).toEqual([waiting]);
  expect(await audit()).toEqual([]);
  const { n } = (await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM revisions WHERE combines IS NOT NULL',
  ).first<{ n: number }>())!;
  expect(n).toBe(0);
}

describe('an edit that fits the newer page', () => {
  it('shows what it changes now, and an approval publishes exactly that', async () => {
    const { kim, waiting, second, reviewer } = await prepare();
    const html = await queue(reviewer);
    expect(html).toContain('The page changed after Kim sent this edit.');
    expect(html).toContain('<ins>Quiet at night.</ins>');
    // What the page has already is no change.
    expect(html).not.toContain('<ins>Green and wide.</ins>');
    expect(html).not.toContain('<del>Green and wide.</del>');
    const { canApprove, fields } = formOf(html, waiting);
    expect(canApprove).toBe(true);
    expect(fields.current_revision_id).toBe(second);

    expect((await decide(reviewer, waiting, fields)).status).toBe(303);
    expect(await live()).toBe(BOTH);
    const id = await current();
    const published = await readVersion(id);
    expect(published).toMatchObject({
      parentRevisionId: second,
      authorId: kim.id,
      summary: 'About the night',
      status: 'published',
      combines: waiting,
    });
    expect(await audit()).toEqual([
      { action: 'revision.approve', target: id, actor_id: reviewer.id },
    ]);
    expect(await inQueue()).toEqual([]);
    // The edit itself is as it was sent.
    expect(await readVersion(waiting)).toMatchObject({ status: 'pending', combinedAs: id });
    expect((await readVersion(waiting)).source).toContain('Green.\n\nOld.\n\nQuiet at night.');
    // It counts for its author like any other approval.
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM revisions WHERE author_id = ? AND status = 'published'",
    )
      .bind(kim.id)
      .first<{ n: number }>();
    expect(row?.n).toBe(1);
  });

  it('says in the history what happened, to everyone', async () => {
    const { kim, waiting, reviewer } = await prepare();
    await decide(reviewer, waiting, formOf(await queue(reviewer), waiting).fields);
    const id = await current();
    const edit = `/edit/${SLUG}/revisions/${waiting}`;
    const result = `/edit/${SLUG}/revisions/${id}`;
    for (const visitor of [null, kim, reviewer]) {
      const history = await page(`/edit/${SLUG}/history`, visitor);
      expect(history).toContain('a reviewer approved it together with the newer changes');
      expect(history).toContain(`<a href="${edit}">See the edit as it was sent</a>`);
      expect(history).toContain('Approved with newer changes');
      expect(history).not.toContain('Waiting for review');
      expect(history).not.toContain('Robin');
      expect(await page(result, visitor)).toContain(`<a href="${edit}">`);
      const sent = await page(edit, visitor);
      expect(sent).toContain(`<a href="${result}">See the version that went live</a>`);
      expect(sent).toContain('<ins>Quiet at night.</ins>');
      expect(sent).not.toContain('/restore"');
    }
    const own = await page('/account/edits', kim);
    expect(own).toContain('Approved with newer changes');
    expect(own).not.toContain('Replaced by a newer version');
  });

  it('closes the questions that the edit answers', async () => {
    await publish(START);
    const kim = await signedIn('new', { id: 'u-kim', name: 'Kim' });
    const asked = await askQuestion(
      request(),
      SLUG,
      { text: 'Is it quiet?', type: 'missing', section: null },
      admin,
    );
    if (asked.status !== 'stored') throw new Error(asked.status);
    const waiting = await suggest(kim.id, EDIT, { questionIds: [asked.id] });
    await publish(THEIRS);
    const reviewer = await signedIn('trusted', { id: 'u-reviewer' });
    const html = await queue(reviewer);
    expect(html).toContain('Questions that this edit answers');
    await decide(reviewer, waiting, formOf(html, waiting).fields);
    const answered = await new D1QuestionRepository(env.DB).answeredOnPage(SLUG);
    expect([...answered.keys()]).toEqual([await current()]);
  });

  it('works for a page that someone else created first', async () => {
    const kim = await signedIn('new', { id: 'u-kim', name: 'Kim' });
    const same = text('Same.', 'Same too.');
    const waiting = await suggest(kim.id, same);
    await publish(same);
    const reviewer = await signedIn('trusted', { id: 'u-reviewer' });
    const html = await queue(reviewer);
    expect(html).toContain('The page already has everything that this edit changes');
    expect(formOf(html, waiting).canApprove).toBe(false);
  });
});

describe('an edit that doesn’t fit', () => {
  it('can’t be approved if both changed the same part, and says who can go on', async () => {
    const { kim, waiting, second, reviewer } = await prepare({
      edit: text('Green and small.', 'Old.', 'Quiet.'),
    });
    const html = await queue(reviewer);
    expect(html).toContain('Someone changed the same part of the page after Kim sent this edit');
    expect(html).toContain('When Kim opens the editor of this page');
    // What the edit changed on the page it was made for.
    expect(html).toContain('<del>Green.</del>');
    expect(formOf(html, waiting).canApprove).toBe(false);
    // Also not by a form that someone made up.
    for (const fields of [
      {},
      { current_revision_id: second, result_hash: '' },
      { current_revision_id: second, result_hash: '00000000' },
    ] as Record<string, string>[]) {
      expect((await decide(reviewer, waiting, fields)).status).toBe(409);
      await expectNothingDone(waiting, second);
    }
    // The author chooses, and a reviewer gets the result.
    const editor = await page(`/edit/${SLUG}`, kim);
    const choice = /name="(choice_[^"]*)"/.exec(editor)?.[1] ?? '';
    const send = async (from: string, changes: Record<string, string>) =>
      (await postForm(`/edit/${SLUG}`, { ...formIn(from), ...changes }, { visitor: kim })).text();
    const chosen = await send(editor, { [choice]: 'both', action: 'combine' });
    await send(chosen, { action: 'publish' });
    const [again] = await inQueue();
    expect(again).not.toBe(waiting);
    expect((await decide(reviewer, again!, {})).status).toBe(303);
    expect(await live()).toBe(text('Green and wide.', 'Green and small.', 'Old.', 'Quiet.'));
  });

  it('links a moderator to the editor if the edit is their own', async () => {
    await publish(START);
    const visitor = await signedIn('trusted');
    await protect();
    await suggest(visitor.id, text('Green and small.', 'Old.', 'Quiet.'), {
      trustLevel: 'trusted',
    });
    await publish(THEIRS);
    await setRole(visitor.id, 'moderator');
    const html = await queue(visitor);
    expect(html).toContain('after you sent this edit');
    expect(html).toContain(`<a href="/edit/${SLUG}">Open your edit in the editor</a>`);
  });

  it('shows nothing of a hidden version, and can only be rejected', async () => {
    const SECRET = 'Quillfeather';
    await publish(START);
    const before = await publish(text(START, SECRET));
    const kim = await signedIn('new', { id: 'u-kim', name: 'Kim' });
    // Kim took the detail out, and changed something else.
    const waiting = await suggest(kim.id, text('Green at night.', 'Old.', 'Quiet.'));
    const last = await publish(START);
    const moderator = await signedIn('moderator');
    const seen = formOf(await queue(moderator), waiting);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO audit_log (id, action, target, created_at, actor_id) VALUES ('h', 'revision.hide', ?, 'x', ?)",
      ).bind(before, moderator.id),
      env.DB.prepare('UPDATE revisions SET hidden = 1 WHERE id = ?').bind(before),
    ]);
    const html = await queue(moderator);
    expect(html).not.toContain(SECRET);
    expect(html).toContain('A moderator hid the version that this edit started from');
    expect(formOf(html, waiting).canApprove).toBe(false);
    // The form from before shows lines of the hidden version, so it's no good any more.
    expect(seen.canApprove).toBe(true);
    const late = await decide(moderator, waiting, seen.fields);
    expect(late.status).toBe(409);
    expect(late.html).not.toContain(SECRET);
    expect(await current()).toBe(last);
    expect(await inQueue()).toEqual([waiting]);
  });
});

describe('while a reviewer decides', () => {
  it('approves nothing if the page changes again', async () => {
    const { waiting, reviewer } = await prepare();
    const { fields } = formOf(await queue(reviewer), waiting);
    const third = await publish(text('New.', THEIRS));
    const { status, html } = await decide(reviewer, waiting, fields);
    expect(status).toBe(409);
    expect(html).toContain('The page changed again while you were reviewing this edit');
    await expectNothingDone(waiting, third);
    // The queue has the new state, and that one can be approved.
    await decide(reviewer, waiting, formOf(await queue(reviewer), waiting).fields);
    expect(await live()).toBe(text('New.', BOTH));
  });

  it('approves nothing if the page changes during the approval', async () => {
    const { waiting, second, reviewer } = await prepare();
    const { fields } = formOf(await queue(reviewer), waiting);
    const deps = request();
    const point = pauseBefore(deps.repo, 'publishPendingRevision');
    const result = approveCombinedEdit(deps, waiting, reviewer, {
      currentRevisionId: second,
      hash: fields.result_hash,
    });
    await point.reachedBy(result);
    const third = await publish('Something else.');
    point.resume();
    expect(await result).toMatchObject({ ok: false, conflict: true });
    await expectNothingDone(waiting, third);
  });

  it('tells the second of two reviewers that the edit is approved', async () => {
    const { waiting, reviewer } = await prepare();
    const other = await signedIn('moderator');
    const { fields } = formOf(await queue(reviewer), waiting);
    expect((await decide(reviewer, waiting, fields)).status).toBe(303);
    const id = await current();
    for (const action of ['approve', 'reject']) {
      const late = await decide(other, waiting, fields, action);
      expect(late.status).toBe(409);
      expect(late.html).toContain('Someone already approved this edit');
      expect(late.html).toContain(`/edit/${SLUG}/revisions/${id}`);
    }
    expect(await current()).toBe(id);
    expect(await audit()).toHaveLength(1);
  });

  it('lets only one of two approvals at the same moment through', async () => {
    const { waiting, second, reviewer } = await prepare();
    const { fields } = formOf(await queue(reviewer), waiting);
    const seen = { currentRevisionId: second, hash: fields.result_hash };
    const deps = request();
    const point = pauseBefore(deps.repo, 'publishPendingRevision');
    const slow = approveCombinedEdit(deps, waiting, reviewer, seen);
    await point.reachedBy(slow);
    expect(await approveCombinedEdit(request(), waiting, reviewer, seen)).toMatchObject({
      ok: true,
    });
    const id = await current();
    point.resume();
    expect(await slow).toMatchObject({ ok: false });
    expect(await current()).toBe(id);
    expect(await audit()).toHaveLength(1);
  });

  it.each<[string, (ids: { reviewer: string; kim: string }) => Promise<unknown>]>([
    ['the reviewer loses the role', ({ reviewer }) => setRole(reviewer, 'new')],
    ['the reviewer is suspended', ({ reviewer }) => suspend(reviewer)],
    ['the page gets protected', () => protect()],
  ])('approves nothing if %s', async (_, change) => {
    const { kim, waiting, second, reviewer } = await prepare();
    const { fields } = formOf(await queue(reviewer), waiting);
    const deps = request();
    const point = pauseBefore(deps.repo, 'publishPendingRevision');
    const result = approveCombinedEdit(deps, waiting, reviewer, {
      currentRevisionId: second,
      hash: fields.result_hash,
    });
    await point.reachedBy(result);
    await change({ reviewer: reviewer.id, kim: kim.id });
    point.resume();
    expect(await result).toMatchObject({ ok: false, refused: true });
    await expectNothingDone(waiting, second);
  });

  it.each([
    ['sends a newer version', 'a newer version'],
    ['has the edit rejected', 'rejected'],
  ])('approves nothing if the author %s', async (_, what) => {
    const { kim, waiting, second, reviewer } = await prepare();
    const { fields } = formOf(await queue(reviewer), waiting);
    const deps = request();
    const point = pauseBefore(deps.repo, 'publishPendingRevision');
    const result = approveCombinedEdit(deps, waiting, reviewer, {
      currentRevisionId: second,
      hash: fields.result_hash,
    });
    await point.reachedBy(result);
    if (what === 'rejected') await decide(reviewer, waiting, {}, 'reject');
    else await suggest(kim.id, text(THEIRS, 'Newer.'));
    point.resume();
    expect(await result).toMatchObject({ ok: false, refused: true });
    expect(await current()).toBe(second);
  });

  it('lets a moderator approve on a protected page, for an author who can’t publish there', async () => {
    const { waiting, reviewer } = await prepare();
    await protect();
    expect(await queue(reviewer)).not.toContain(`/admin/review/${waiting}`);
    const moderator = await signedIn('moderator');
    const { fields } = formOf(await queue(moderator), waiting);
    expect((await decide(reviewer, waiting, fields)).status).toBe(403);
    expect((await decide(moderator, waiting, fields)).status).toBe(303);
    expect(await live()).toBe(BOTH);
  });
});

describe('the editor of an author whose edit went live with newer changes', () => {
  it('has only the newer changes to add', async () => {
    await publish(START);
    const kim = await signedIn('new', { id: 'u-kim', name: 'Kim' });
    const waiting = await suggest(kim.id, EDIT);
    const form = await page(`/edit/${SLUG}`, kim);
    await publish(THEIRS);
    const reviewer = await signedIn('trusted', { id: 'u-reviewer' });
    await decide(reviewer, waiting, formOf(await queue(reviewer), waiting).fields);

    const body = text('Green.', 'Old.', 'Quiet at night, and dark.');
    const send = async (html: string, changes: Record<string, string>) => {
      const fields = { ...formIn(html), action: 'publish', ...changes };
      const response = await postForm(`/edit/${SLUG}`, fields, { visitor: kim });
      return { status: response.status, html: await response.text() };
    };
    // Both changed the same line of the page, but one of the changes is the author's own.
    const merged = await send(form, { body });
    expect(merged.status).toBe(409);
    expect(merged.html).not.toContain('value="combine"');
    expect(formIn(merged.html)).toMatchObject({
      base_revision_id: await current(),
      waiting_revision_id: '',
      body: text('Green and wide.', 'Old.', 'Quiet at night, and dark.'),
    });

    // With a conflict, the form keeps the edit as its start.
    const clash = await send(form, { body: text('Green and small.', 'Old.', 'Quiet at night.') });
    expect(clash.html).toContain('value="combine"');
    expect(formIn(clash.html)).toMatchObject({ base_revision_id: waiting });
    const choice = /name="(choice_[^"]*)"/.exec(clash.html)?.[1] ?? '';
    const chosen = await send(clash.html, { [choice]: 'mine', action: 'combine' });
    expect(formIn(chosen.html).body).toBe(text('Green and small.', 'Old.', 'Quiet at night.'));

    expect((await send(merged.html, {})).status).toBe(200);
    expect(await inQueue()).toHaveLength(1);
  });
});

describe('a race between the author and a reviewer', () => {
  it.each([
    ['while the author chooses', false],
    ['during the request of the author', true],
  ])('keeps the choices if the edit is approved %s', async (_, isDuring) => {
    await publish(START);
    const kim = await signedIn('new', { id: 'u-kim', name: 'Kim' });
    const waiting = await suggest(kim.id, EDIT);
    const form = await page(`/edit/${SLUG}`, kim);
    await publish(THEIRS);
    const reviewer = await signedIn('trusted', { id: 'u-reviewer' });
    const { fields } = formOf(await queue(reviewer), waiting);
    const send = async (html: string, changes: Record<string, string>) => {
      const sent = { ...formIn(html), action: 'publish', ...changes };
      const response = await postForm(`/edit/${SLUG}`, sent, { visitor: kim });
      return { status: response.status, html: await response.text() };
    };
    const body = text('Green and small.', 'Old.', 'Quiet at night, and dark.');
    const approve = async () => expect((await decide(reviewer, waiting, fields)).status).toBe(303);

    let asked: { html: string };
    if (isDuring) {
      // The second look at the account is right before the edit is stored.
      const pause = pauseNext(D1AccountRepository.prototype, 'standing', 1);
      const sending = send(form, { body });
      await pause.reached;
      await approve();
      pause.resume();
      asked = await sending;
      // The form knows that the edit is live, so its next answer asks the same.
      expect(formIn(asked.html)).toMatchObject({ base_revision_id: waiting });
      expect(formIn(asked.html).waiting_revision_id).toBe('');
    } else {
      asked = await send(form, { body });
      await approve();
    }
    // Only the line that Dot changed is a question, and none of Kim's own words.
    const ids = conflictsIn(asked.html);
    expect(ids).toHaveLength(1);
    const chosen = await send(asked.html, { [`choice_${ids[0]}`]: 'mine', action: 'combine' });
    expect(chosen.html).toContain('The text below has what you chose');
    expect(formIn(chosen.html)).toMatchObject({ base_revision_id: await current(), body });
  });
});

describe('the database', () => {
  const insert = (values: Record<string, string>) => {
    const row = {
      id: 'made-up',
      page_slug: SLUG,
      author_id: 'u-kim',
      source: 'x',
      status: 'pending',
      created_at: 'x',
      ...values,
    };
    const names = Object.keys(row);
    return env.DB.prepare(
      `INSERT INTO revisions (${names.join()}) VALUES (${names.map(() => '?').join()})`,
    )
      .bind(...Object.values(row))
      .run();
  };

  it('takes only an edit that waits, by the same author on the same page, and only once', async () => {
    const { first, waiting, reviewer } = await prepare();
    const refused = /only an edit that waits can go live with newer changes/;
    for (const values of [
      { author_id: 'u-reviewer' },
      { page_slug: 'another-page' },
      { status: 'published' },
      { combines: first },
      { combines: 'nothing' },
    ] as Record<string, string>[])
      await expect(insert({ combines: waiting, ...values })).rejects.toThrow(refused);
    await decide(reviewer, waiting, formOf(await queue(reviewer), waiting).fields);
    await expect(insert({ combines: waiting })).rejects.toThrow(/UNIQUE/);
    await expect(
      env.DB.prepare('UPDATE revisions SET combines = NULL WHERE id = ?')
        .bind(await current())
        .run(),
    ).rejects.toThrow(/immutable/);
  });
});

describe('hiding an edit that went live with newer changes', () => {
  const versionPath = (id: string) => `/admin/versions/${id}`;

  /** Sends the form of `html` for the versions `ids`. */
  async function change(
    visitor: Visitor,
    id: string,
    action: 'hide' | 'show',
    ids: readonly string[] = [],
  ) {
    const html = await page(versionPath(id), visitor);
    const form = html.split(`name="action" value="${action}"`)[1] ?? '';
    const body = new URLSearchParams({
      csrf: visitor.csrf,
      action,
      reason: 'Private details',
      state: /name="state" value="([^"]*)"/.exec(form)?.[1] ?? '',
    });
    for (const one of ids) {
      body.append('listed', one);
      body.append('version', one);
    }
    const headers = { cookie: visitor.cookie, origin: ORIGIN };
    return call(
      new Request(`${ORIGIN}${versionPath(id)}`, {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
      }),
    );
  }

  async function approved() {
    const start = await prepare();
    await decide(
      start.reviewer,
      start.waiting,
      formOf(await queue(start.reviewer), start.waiting).fields,
    );
    return { ...start, combined: await current(), moderator: await signedIn('moderator') };
  }

  it('says that the page still has its lines', async () => {
    const { waiting, moderator } = await approved();
    const html = await page(versionPath(waiting), moderator);
    expect(html).toContain('The page still has a line from this version');
    expect(html).toContain('<li>Quiet at night.</li>');
    expect(html).not.toContain('never went live');
    expect(html).toContain('This edit went live together with newer changes');
    expect(html).not.toContain('is rejected when you hide it');
  });

  it('offers the version that went live, and hides and shows the edit without a rejection', async () => {
    const { kim, waiting, combined, moderator } = await approved();
    await publish('Something else.');
    const html = await page(versionPath(waiting), moderator);
    expect(html).toContain(`name="version" value="${combined}"`);
    expect(html).not.toContain('The page still has');
    expect((await change(moderator, waiting, 'hide', [waiting, combined])).status).toBe(200);

    const edit = `/edit/${SLUG}/revisions/${waiting}`;
    for (const visitor of [null, kim, moderator])
      for (const path of [edit, `/edit/${SLUG}/revisions/${combined}`])
        expect(await page(path, visitor)).not.toContain('Quiet at night');
    const count = async (action: string) =>
      (await audit()).filter((row) => row.action === action).length;
    expect([await count('revision.hide'), await count('revision.reject')]).toEqual([2, 0]);
    expect(await inQueue()).toEqual([]);

    const boss = await signedIn('admin');
    const hidden = await page(versionPath(waiting), boss);
    expect(hidden).toContain('Everyone can read it in the history then. Other');
    expect((await change(boss, waiting, 'show')).status).toBe(303);
    // It's as it was before, and its result stays hidden.
    for (const visitor of [null, kim]) {
      const sent = await page(edit, visitor);
      expect(sent).toContain('<ins>Quiet at night.</ins>');
      expect(sent).toContain('Approved with newer changes');
      expect(sent).not.toContain('Reviewers rejected this edit');
    }
    expect(await page(`/edit/${SLUG}/revisions/${combined}`, kim)).not.toContain('Quiet at night');
    expect(await readVersion(waiting)).toMatchObject({ status: 'pending', combinedAs: combined });
  });

  it('still rejects an edit that waits', async () => {
    const { waiting } = await prepare();
    const moderator = await signedIn('moderator');
    expect((await change(moderator, waiting, 'hide', [waiting])).status).toBe(200);
    expect((await audit()).map(({ action }) => action)).toEqual([
      'revision.hide',
      'revision.reject',
    ]);
    await expect(
      env.DB.prepare("UPDATE revisions SET status = 'pending' WHERE id = ?").bind(waiting).run(),
    ).rejects.toThrow(/a hidden version cannot wait for review/);
  });
});
