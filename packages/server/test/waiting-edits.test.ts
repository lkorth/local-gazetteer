import { env } from 'cloudflare:workers';
import { photoLine } from '@local-gazetteer/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  D1AccountRepository,
  D1PageProtection,
  D1PageRepository,
  D1QuestionRepository,
  approveRevision,
  askQuestion,
  submitRevision,
} from '../src/index.js';
import { formIn } from './editor-form.js';
import { admin, makeDeps, pauseAfter, readVersion, revision, source } from './helpers.js';
import type { Visitor } from './http.js';
import { get, postForm, signedIn } from './http.js';
import { uploaded } from './photo-helpers.js';

// The edits that wait for review, in the editor and in the review queue (decision 0008).

afterEach(() => vi.restoreAllMocks());

const OWN = 'Your edit is waiting for review';
const OTHERS = 'Someone else’s edit is waiting for review';
const SENT_ANOTHER = 'You already sent another version';

const repo = () => new D1PageRepository(env.DB);
const request = () => makeDeps({ newId: () => crypto.randomUUID() });
const topic = (body: string, title = 'Elm Park') => source({ title, type: 'topic' }, body);

/** Publishes a page as somebody else. */
async function publishPage(body: string, slug = 'elm-park', src = topic(body)) {
  const result = await submitRevision(request(), revision(slug, src));
  if (!result.ok) throw new Error(result.errors.join());
  return result.revisionId;
}

const page = async (path: string, visitor: Visitor | null) => (await get(path, { visitor })).text();
const open = (visitor: Visitor, slug = 'elm-park') => page(`/edit/${slug}`, visitor);

/** Sends the form of `html` with another text. */
async function send(
  visitor: Visitor,
  html: string,
  changes: Record<string, string>,
  slug = 'elm-park',
) {
  const response = await postForm(
    `/edit/${slug}`,
    { ...formIn(html), action: 'publish', ...changes },
    { visitor },
  );
  return { status: response.status, html: await response.text() };
}

/** Opens the editor and publishes another text. The edit has to wait. Returns its id. */
async function suggest(visitor: Visitor, body: string, slug = 'elm-park', title = 'Elm Park') {
  const { status, html } = await send(
    visitor,
    await open(visitor, slug),
    { body, title, type: 'topic' },
    slug,
  );
  expect(status).toBe(200);
  expect(html).toContain('Thank you. Your edit is waiting for review');
  return /\/revisions\/([^"]+)"/.exec(html)?.[1] ?? '';
}

/**
 * Stops the next request right after it read this, as if another request came in between. `skip`
 * calls go through before that.
 */
function pauseNext<T extends object>(target: T, method: keyof T & string, skip = 0) {
  let arrive = () => {};
  let resume = () => {};
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const released = new Promise<void>((resolve) => (resume = resolve));
  const original = target[method] as (...args: unknown[]) => Promise<unknown>;
  let calls = 0;
  Object.assign(target, {
    async [method](this: T, ...args: unknown[]) {
      const isPaused = calls++ === skip;
      const result = await original.apply(this, args);
      if (isPaused) {
        arrive();
        await released;
      }
      return result;
    },
  });
  return {
    reached,
    resume: () => {
      Object.assign(target, { [method]: original });
      resume();
    },
  };
}

const statuses = async () =>
  (
    await env.DB.prepare('SELECT source, status FROM revisions ORDER BY created_at').all<{
      source: string;
      status: string;
    }>()
  ).results.map((r) => [r.source.split('---\n\n')[1], r.status]);
const inQueue = async () =>
  (await repo().pendingRevisions(10, { withoutProtected: false })).map((r) => r.id);
const decide = (visitor: Visitor, id: string, action: 'approve' | 'reject') =>
  postForm(`/admin/review/${id}`, { action }, { visitor });

async function protect(slug: string) {
  const moderator = await signedIn('moderator', { id: 'u-protects' });
  const outcome = await new D1PageProtection(env.DB).change({ slug, version: '' }, true, {
    actorId: moderator.id,
    reason: 'Rules',
    region: null,
    now: new Date(),
    newId: () => crypto.randomUUID(),
  });
  expect(outcome).toBe('changed');
}

describe('the editor of someone whose edit waits', () => {
  it('starts from that edit, says so, and sends a new version that replaces it', async () => {
    const base = await publishPage('Green.');
    const visitor = await signedIn('new');
    const first = await suggest(visitor, 'Green and shady.');

    const html = await open(visitor);
    expect(html).toContain(OWN);
    expect(html).toContain('reviewers get that one instead');
    expect(html).toContain(`href="/edit/elm-park/revisions/${first}"`);
    expect(html).toContain(`data-waiting="${first}"`);
    expect(formIn(html)).toMatchObject({
      base_revision_id: base,
      waiting_revision_id: first,
      body: 'Green and shady.',
    });

    const second = await suggest(visitor, 'Green, shady and quiet.');
    expect(await inQueue()).toEqual([second]);
    expect(await repo().countPendingRevisions({ withoutProtected: false })).toBe(1);
    expect(formIn(await open(visitor)).body).toBe('Green, shady and quiet.');
    // Nothing is deleted, and nothing changed about the first one in the database.
    expect(await statuses()).toEqual([
      ['Green.', 'published'],
      ['Green and shady.', 'pending'],
      ['Green, shady and quiet.', 'pending'],
    ]);
  });

  it('starts from the edit on a page that isn’t published yet', async () => {
    const visitor = await signedIn('new');
    await suggest(visitor, 'A bench.', 'blue-bench', 'The Blue Bench');
    const html = await open(visitor, 'blue-bench');
    expect(html).toContain('<h1>Create “The Blue Bench”</h1>');
    expect(html).toContain(OWN);
    expect(formIn(html)).toMatchObject({ base_revision_id: '', body: 'A bench.' });
    const second = await suggest(visitor, 'A painted bench.', 'blue-bench', 'The Blue Bench');
    expect(await inQueue()).toEqual([second]);

    const add = await page('/edit?title=Blue+Bench', visitor);
    expect(add).toContain('You’ve already written this page');
    expect(add).toContain('<a href="/edit/blue-bench">Keep working on your page</a>');
    const other = await page('/edit?title=Blue+Bench', await signedIn('trusted'));
    expect(other).toContain('Someone has already written this page');
  });

  it('keeps the start of the form through a preview and a problem', async () => {
    const base = await publishPage('Green.');
    const visitor = await signedIn('new');
    const first = await suggest(visitor, 'Green and shady.');
    const html = await open(visitor);
    const attempts: Record<string, string>[] = [{ action: 'preview' }, { title: '' }];
    for (const changes of attempts) {
      const again = await send(visitor, html, { body: 'Third.', ...changes });
      expect(again.html).toContain(OWN);
      expect(formIn(again.html)).toMatchObject({
        base_revision_id: base,
        waiting_revision_id: first,
        body: 'Third.',
      });
    }
  });

  it('links to the sent edit, and to the page only if there is one', async () => {
    await publishPage('Green.');
    const visitor = await signedIn('new');
    const known = await send(visitor, await open(visitor), { body: 'Shady.' });
    expect(known.html).toMatch(/href="\/edit\/elm-park\/revisions\/[^"]+">See the edit you sent/);
    expect(known.html).toContain('<a href="/elm-park">Back to “Elm Park”</a>');
    expect(known.html).toContain('data-clear-draft="elm-park"');
    const fresh = await send(
      visitor,
      await open(visitor, 'blue-bench'),
      { type: 'topic', body: 'A bench.' },
      'blue-bench',
    );
    expect(fresh.html).toContain('See the edit you sent');
    expect(fresh.html).not.toContain('Back to “');
  });

  it('stores nothing for a second press of the button, or without a change', async () => {
    await publishPage('Green.');
    const visitor = await signedIn('new');
    const html = await open(visitor);
    const first = await suggest(visitor, 'Shady.');
    const twice = await send(visitor, html, { body: 'Shady.' });
    expect(twice.status).toBe(200);
    expect(twice.html).toContain(`/revisions/${first}"`);

    const same = await send(visitor, await open(visitor), {});
    expect(same.status).toBe(422);
    expect(same.html).toContain('You haven’t changed anything since you sent this edit.');
    expect(await statuses()).toHaveLength(2);
  });

  it('shows the other version before a form from the published text replaces it', async () => {
    await publishPage('Green.');
    const visitor = await signedIn('new');
    const tab = await open(visitor);
    const first = await suggest(visitor, 'Sent from another tab.');
    const refused = await send(visitor, tab, { body: 'From this tab.' });
    expect(refused.status).toBe(409);
    expect(refused.html).toContain(SENT_ANOTHER);
    expect(refused.html).toContain('<ins>Sent from another tab.</ins>');
    expect(refused.html).toContain('<del>Green.</del>');
    expect(formIn(refused.html)).toMatchObject({
      waiting_revision_id: first,
      body: 'From this tab.',
    });
    expect(await inQueue()).toEqual([first]);
    // The author decided, so the next press goes through.
    expect((await send(visitor, refused.html, {})).status).toBe(200);
    expect(await inQueue()).toHaveLength(1);
    expect(await inQueue()).not.toEqual([first]);
  });

  it('shows what changed on the page since the edit was sent', async () => {
    await publishPage('Green.\n\nOld.');
    const visitor = await signedIn('new');
    const first = await suggest(visitor, 'Green.\n\nOld.\n\nMine.');
    const newer = await publishPage('Theirs.\n\nGreen.\n\nOld.');
    const html = await open(visitor);
    expect(html).toContain('changed this page after you sent your edit');
    expect(html).toContain('Your changes and theirs are both in the text below.');
    expect(html).toContain('<ins>Theirs.</ins>');
    expect(html).not.toContain('<ins>Mine.</ins>');
    expect(html).not.toContain(OWN);
    // Nothing was sent here, so nothing takes the focus from the reader.
    expect(html).not.toContain('role="alert"');
    expect(formIn(html)).toMatchObject({
      base_revision_id: newer,
      waiting_revision_id: first,
      body: 'Theirs.\n\nGreen.\n\nOld.\n\nMine.',
    });
    // A preview doesn't say that a reviewer can still approve the edit.
    expect((await send(visitor, html, { action: 'preview' })).html).not.toContain(OWN);
    // The text with both can be approved now.
    const second = await suggest(visitor, formIn(html).body!);
    expect(await inQueue()).toEqual([second]);
    expect((await approveRevision(request(), second, { id: 'system' })).ok).toBe(true);
  });

  it('goes on without a conflict if the edit was approved in the meantime', async () => {
    await publishPage('Green.');
    const visitor = await signedIn('new');
    const first = await suggest(visitor, 'Green and shady.');
    const html = await open(visitor);
    expect((await approveRevision(request(), first, { id: 'system' })).ok).toBe(true);
    const next = await send(visitor, html, { body: 'Green, shady and quiet.' });
    expect(next.status).toBe(200);
    const [id] = await inQueue();
    expect((await repo().getRevision(id!))?.parentRevisionId).toBe(first);

    // With yet another edit in between, the form shows only that one.
    const other = await open(visitor);
    expect((await approveRevision(request(), id!, { id: 'system' })).ok).toBe(true);
    await publishPage('Green, shady and quiet. Theirs.');
    const conflict = await send(visitor, other, { body: 'Mine.' });
    expect(conflict.status).toBe(409);
    expect(conflict.html).toContain('changed this page while you were editing');
    expect(conflict.html).toContain('<del>Green, shady and quiet.</del>');
  });

  it('goes on after a rejection from the text in the form', async () => {
    await publishPage('Green.');
    const visitor = await signedIn('new');
    const first = await suggest(visitor, 'Shady.');
    const html = await open(visitor);
    await decide(await signedIn('trusted'), first, 'reject');
    expect((await send(visitor, html, { body: 'Shady. See the sign.' })).status).toBe(200);
    expect(await inQueue()).toHaveLength(1);
    await decide(await signedIn('moderator'), (await inQueue())[0]!, 'reject');
    // Nothing waits any more, so the form has the published text.
    const fresh = await open(visitor);
    expect(fresh).not.toContain(OWN);
    expect(formIn(fresh)).toMatchObject({ waiting_revision_id: '', body: 'Green.' });
  });

  it('never takes the edit of someone else for the start of a form', async () => {
    await publishPage('Green.');
    const other = await suggest(await signedIn('new', { id: 'u-other' }), 'Secret plan.');
    await decide(await signedIn('trusted'), other, 'reject');
    const visitor = await signedIn('new');
    const html = await open(visitor);
    await suggest(visitor, 'Mine.');
    const refused = await send(visitor, html, { body: 'Later.', waiting_revision_id: other });
    expect(refused.html).toContain(SENT_ANOTHER);
    expect(refused.html).not.toContain('Secret plan.');
  });

  it('goes live right away for someone who became trusted, and the old one leaves the queue', async () => {
    await publishPage('Green.');
    const visitor = await signedIn('new');
    await suggest(visitor, 'Shady.');
    await env.DB.prepare("UPDATE users SET trust_level = 'trusted' WHERE id = ?")
      .bind(visitor.id)
      .run();
    const html = await open(visitor);
    expect(html).toContain('it goes live right away, and nobody has to review the old one');
    // Also without a change: nobody has to approve it any more.
    const sent = await send(visitor, html, {});
    expect(sent.status).toBe(303);
    expect(await inQueue()).toEqual([]);
    expect(await page('/edit/elm-park/history', null)).toContain('Replaced by a newer version');
  });

  it('works on the page of an area, with its fixed title', async () => {
    const visitor = await signedIn('new');
    const first = await suggest(visitor, 'The oldest part.', 'areas/old-town', 'Old Town');
    const html = await open(visitor, 'areas/old-town');
    expect(html).toContain(OWN);
    expect(html).toContain('This page describes Old Town');
    expect(formIn(html)).toMatchObject({ waiting_revision_id: first, body: 'The oldest part.' });
    const second = await suggest(visitor, 'The oldest part of all.', 'areas/old-town', 'Old Town');
    expect(await inQueue()).toEqual([second]);
  });

  it('shows the photos that wait too', async () => {
    await publishPage('Green.');
    const visitor = await signedIn('new');
    const photo = await uploaded(visitor);
    await suggest(visitor, `Shady.\n\n${photoLine({ id: photo.id, description: 'Elms' })}`);
    const html = await open(visitor);
    expect(formIn(html).body).toContain(`/media/${photo.id}`);
    // The choice of the main photo has the picture, which only the uploader and reviewers see.
    expect(html).toMatch(new RegExp(`name="main_photo" value="/media/${photo.id}"> <picture>`));
    const chosen = await send(visitor, html, { main_photo: `/media/${photo.id}` });
    expect(chosen.status).toBe(200);
    expect(formIn(await open(visitor)).main_photo).toBe(`/media/${photo.id}`);
  });
});

describe('the editor while the edit of someone else waits', () => {
  it('links to the edit and says what happens to it', async () => {
    await publishPage('Green.');
    const newbie = await signedIn('new', { id: 'u-newbie', name: 'Kim' });
    const waiting = await suggest(newbie, 'Shady.');

    const other = await open(await signedIn('new'));
    expect(other).toContain(OTHERS);
    expect(other).toContain(`<a href="/edit/elm-park/revisions/${waiting}">Read the edit by Kim`);
    expect(other).toContain('reviewers can approve only one of the two');
    expect(other).not.toContain('/admin/review');
    expect(formIn(other)).toMatchObject({ waiting_revision_id: '', body: 'Green.' });

    for (const level of ['trusted', 'moderator'] as const) {
      const visitor = await signedIn(level);
      const html = await open(visitor);
      expect(html).toContain('If you publish before it’s reviewed, nobody can approve it any more');
      expect(html).toContain('<a href="/admin/review">review it first</a>');
    }

    // That is what happens: the edit stays in the queue, and it can only be rejected.
    const trusted = await signedIn('trusted', { id: 'u-publishes' });
    expect((await send(trusted, await open(trusted), { body: 'Quiet.' })).status).toBe(303);
    expect(await inQueue()).toEqual([waiting]);
    expect(await approveRevision(request(), waiting, { id: 'system' })).toMatchObject({
      ok: false,
    });
    const outdated = await open(trusted);
    expect(outdated).toContain('The page has changed since, so nobody can approve it any more.');
  });

  it('counts the edits of several people, and shows the own one too', async () => {
    const people = [];
    for (const id of ['u-a', 'u-b', 'u-c']) people.push(await signedIn('new', { id }));
    // Each one had the editor open before the others sent anything.
    for (const [i, visitor] of people.entries())
      await suggest(visitor, `Version ${i}.`, 'blue-bench', 'The Blue Bench');
    const html = await open(people[0]!, 'blue-bench');
    expect(html).toContain(OWN);
    expect(html).toContain('2 edits by other people are waiting for review');
    expect(html).toContain('<a href="/edit/blue-bench/history">See the edits');
    expect(await inQueue()).toHaveLength(3);
  });

  it('tells a trusted editor of a protected page that only one can be approved', async () => {
    await publishPage('Green.');
    await protect('elm-park');
    await suggest(await signedIn('trusted', { id: 'u-first' }), 'Shady.');
    const visitor = await signedIn('trusted');
    const html = await open(visitor);
    expect(html).toContain('Every change to this page needs approval');
    expect(html).toContain('reviewers can approve only one of the two');
    expect(html).not.toContain('review it first');
    expect(await open(await signedIn('moderator'))).toContain('review it first');
    await suggest(visitor, 'Quiet.');
    const second = await suggest(visitor, 'Quiet and shady.');
    expect(await inQueue()).toHaveLength(2);
    expect(await inQueue()).toContain(second);
  });
});

describe('reviewing an edit with a newer version', () => {
  async function twoVersions() {
    await publishPage('Green.');
    const author = await signedIn('new', { id: 'u-author', name: 'Kim' });
    const first = await suggest(author, 'First.');
    const second = await suggest(author, 'Second.');
    return { author, first, second, reviewer: await signedIn('trusted') };
  }

  it('shows only the newest version, with links to the others', async () => {
    const { author, first, second, reviewer } = await twoVersions();
    const queue = await page('/admin/review', reviewer);
    expect(queue.match(/class="review-item"/g)).toHaveLength(1);
    expect(queue).toContain(`action="/admin/review/${second}"`);
    expect(queue).toContain(`(<a href="/edit/elm-park/revisions/${first}">`);
    expect(queue).toContain('you only need to review this one');

    const own = await page('/account/edits', author);
    expect(own).toContain('Replaced by a newer version');
    const waiting = await page('/account/edits?show=waiting', author);
    expect(waiting).toContain(second);
    expect(waiting).not.toContain(first);
    expect(await page('/account', author)).toContain('One edit is waiting for review');
    const version = await page(`/edit/elm-park/revisions/${first}`, null);
    expect(version).toContain('Replaced by a newer version');
    expect(version).toContain('Kim sent a newer version of this edit. Only reviewers');
  });

  it('publishes the newest version', async () => {
    const { first, second, reviewer } = await twoVersions();
    expect((await decide(reviewer, second, 'approve')).status).toBe(303);
    expect((await repo().getPage('elm-park'))?.currentRevisionId).toBe(second);
    expect(await inQueue()).toEqual([]);
    expect((await repo().getRevisionSummary(first))?.replaced).toBe(true);
  });

  it('rejects the versions before it too, so none of them comes back to the queue', async () => {
    const { author, first, second, reviewer } = await twoVersions();
    const other = await suggest(await signedIn('new'), 'Someone else.');
    expect((await decide(reviewer, second, 'reject')).status).toBe(303);
    expect(await inQueue()).toEqual([other]);
    for (const id of [first, second]) {
      expect((await repo().getRevisionSummary(id))?.status).toBe('rejected');
      const path = `/edit/elm-park/revisions/${id}`;
      expect(await page(path, null)).toContain('Reviewers rejected this edit');
      expect(await page(path, author)).toMatch(/<ins>(First|Second)\.<\/ins>/);
    }
    const { results } = await env.DB.prepare(
      "SELECT target, actor_id FROM audit_log WHERE action = 'revision.reject' ORDER BY target",
    ).all();
    expect(results).toEqual(
      [first, second].sort().map((target) => ({ target, actor_id: reviewer.id })),
    );
    // A second decision changes nothing.
    await decide(reviewer, second, 'reject');
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM audit_log').first('n')).toBe(2);
  });

  it('refuses a decision about a version that was replaced meanwhile', async () => {
    const { first, second, reviewer } = await twoVersions();
    for (const action of ['approve', 'reject'] as const) {
      const response = await decide(reviewer, first, action);
      expect(response.status).toBe(409);
      expect(await response.text()).toContain('Kim sent a newer version');
    }
    expect(await inQueue()).toEqual([second]);
  });

  it('refuses it in the transaction too', async () => {
    await publishPage('Green.');
    const author = await signedIn('new', { id: 'u-author' });
    const first = await suggest(author, 'First.');
    const deps = request();
    const look = pauseAfter(deps.repo, 'getRevision');
    const approval = approveRevision(deps, first, { id: 'system' });
    await look.reachedBy(approval);
    const second = await suggest(author, 'Second.');
    look.resume();
    expect(await approval).toMatchObject({ ok: false, refused: true });
    expect(await inQueue()).toEqual([second]);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM audit_log').first('n')).toBe(0);
  });

  it('keeps an edit in the queue after a later one by its author was rejected before', async () => {
    // Such edits exist from before the review of one covered the others.
    const { first, second } = await twoVersions();
    await env.DB.prepare("UPDATE revisions SET status = 'rejected' WHERE id = ?")
      .bind(second)
      .run();
    expect(await inQueue()).toEqual([first]);
  });

  it('says before a restore that it replaces the own edit', async () => {
    const old = await publishPage('Green.');
    await publishPage('Greener.');
    await protect('elm-park');
    const visitor = await signedIn('trusted');
    const path = `/edit/elm-park/revisions/${old}`;
    expect(await page(path, visitor)).not.toContain('It replaces your own edit');
    await suggest(visitor, 'Shady.');
    expect(await page(path, visitor)).toContain('It replaces your own edit');
    expect(await page(path, await signedIn('moderator'))).not.toContain('It replaces');
  });

  it('shows a replaced version only to its author and to reviewers', async () => {
    await publishPage('Green.');
    const author = await signedIn('new', { id: 'u-author', name: 'Kim' });
    const photo = await uploaded(author);
    const line = photoLine({ id: photo.id, description: 'Elms' });
    const first = await suggest(author, `Abuse.\n\n${line}`);
    const path = `/edit/elm-park/revisions/${first}`;
    expect(await page(path, null)).toContain('Abuse.');
    const second = await suggest(author, 'Clean.');
    const reviewer = await signedIn('trusted');
    const stranger = await signedIn('new');
    const isHidden = async () => {
      for (const visitor of [null, stranger]) {
        const html = await page(path, visitor);
        expect(html).not.toContain('Abuse.');
        expect(html).not.toContain(photo.id);
        expect(html).toContain('Kim sent a newer version of this edit.');
      }
      for (const visitor of [author, reviewer])
        expect(await page(path, visitor)).toContain('Abuse.');
    };
    await isHidden();
    expect((await decide(reviewer, second, 'approve')).status).toBe(303);
    await isHidden();
  });

  it('shows the summary of a rejected or a replaced edit to the same people as its text', async () => {
    await publishPage('Green.');
    const author = await signedIn('new', { id: 'u-author', name: 'Kim' });
    const sendWith = async (body: string, edit_summary: string) => {
      const { html } = await send(author, await open(author), { body, edit_summary });
      return /\/revisions\/([^"]+)"/.exec(html)?.[1] ?? '';
    };
    const first = await sendWith('One.', 'An insult');
    expect(await page('/edit/elm-park/history', null)).toContain('An insult');
    const second = await sendWith('Two.', 'A threat');
    const reviewer = await signedIn('trusted');
    await decide(reviewer, second, 'reject');
    const third = await sendWith('Three.', 'A rant');
    await sendWith('Four.', 'Added the pond');
    const stranger = await signedIn('new');

    const secrets = { [first]: 'An insult', [second]: 'A threat', [third]: 'A rant' };
    for (const visitor of [null, stranger, author, reviewer]) {
      const maySee = visitor === author || visitor === reviewer;
      const history = await page('/edit/elm-park/history', visitor);
      expect(history).toContain('Added the pond');
      expect(history).toContain('<span class="badge">Rejected</span>');
      for (const [id, summary] of Object.entries(secrets)) {
        expect(history.includes(summary), summary).toBe(maySee);
        const edit = await page(`/edit/elm-park/revisions/${id}`, visitor);
        expect(edit.includes(summary), summary).toBe(maySee);
      }
    }
  });

  it('takes the title of a page that isn’t published from the newest version', async () => {
    const visitor = await signedIn('new');
    const first = await suggest(visitor, 'A bench.', 'blue-bench', 'Rude words');
    await suggest(visitor, 'A bench.', 'blue-bench', 'The Blue Bench');
    for (const path of ['history', `revisions/${first}`])
      expect(await page(`/edit/blue-bench/${path}`, null)).not.toContain('Rude words');
    expect(await page('/edit/blue-bench/history', null)).toContain('The Blue Bench');
  });

  it('counts a version from before a published one as replaced by that one', async () => {
    const { author, first, second, reviewer } = await twoVersions();
    await decide(reviewer, second, 'approve');
    const third = await suggest(author, 'Third.');
    expect(await repo().replacedBy(third)).toEqual([]);
    expect(await page('/admin/review', reviewer)).not.toContain('in place of an earlier version');
    await decide(reviewer, third, 'reject');
    expect(await repo().getRevisionSummary(first)).toMatchObject({
      status: 'pending',
      replaced: true,
    });
  });

  it('says so if the newer version comes during the decision', async () => {
    await publishPage('Green.');
    const author = await signedIn('new', { id: 'u-author', name: 'Kim' });
    const reviewer = await signedIn('trusted');
    for (const action of ['approve', 'reject'] as const) {
      const first = await suggest(author, `First, to ${action}.`);
      const look = pauseNext(D1PageRepository.prototype, 'getRevisionSummary');
      const decision = decide(reviewer, first, action);
      await look.reached;
      await repo().insertRevision({
        ...(await readVersion(first)),
        id: `newer-${action}`,
        source: topic(`Newer than ${action}.`),
      });
      look.resume();
      const response = await decision;
      expect(response.status).toBe(409);
      expect(await response.text()).toContain('Kim sent a newer version');
    }
  });

  it('knows the newer version also if the clock of another Worker is behind', async () => {
    const { second } = await twoVersions();
    const record = await readVersion(second);
    await repo().insertRevision({ ...record, id: 'late', createdAt: '2020-01-01T00:00:00.000Z' });
    expect(await inQueue()).toEqual(['late']);
  });
});

describe('two versions at the same moment', () => {
  /** Sends both forms so that neither request sees the edit of the other one at first. */
  async function race(bodies: [string, string]) {
    await publishPage('Green.');
    const visitor = await signedIn('new');
    const html = await open(visitor);
    const look = pauseNext(D1PageRepository.prototype, 'waitingRevisions');
    const slow = send(visitor, html, { body: bodies[0] });
    await look.reached;
    const fast = await send(visitor, html, { body: bodies[1] });
    look.resume();
    return { fast, slow: await slow };
  }

  it('shows the other version before one replaces it', async () => {
    const { fast, slow } = await race(['Slow.', 'Fast.']);
    expect(fast.status).toBe(200);
    expect(slow.status).toBe(409);
    expect(slow.html).toContain(SENT_ANOTHER);
    expect(slow.html).toContain('<ins>Fast.</ins>');
    expect(formIn(slow.html).body).toBe('Slow.');
    expect(await statuses()).toHaveLength(2);
  });

  it('stores the same text once', async () => {
    const { fast, slow } = await race(['Same.', 'Same.']);
    expect([fast.status, slow.status]).toEqual([200, 200]);
    expect(slow.html).toContain(`/revisions/${(await inQueue())[0]}"`);
    expect(await statuses()).toHaveLength(2);
  });

  it('is no conflict if a reviewer approves the start of the form during the request', async () => {
    await publishPage('Green.');
    const visitor = await signedIn('new');
    let last = await suggest(visitor, 'Shady.');
    for (const look of [
      () => pauseNext(D1PageRepository.prototype, 'waitingRevisions'),
      // The second look at the account is right before the edit is stored.
      () => pauseNext(D1AccountRepository.prototype, 'standing', 1),
    ]) {
      const html = await open(visitor);
      const pause = look();
      const sending = send(visitor, html, { body: `After ${last}.` });
      await pause.reached;
      expect((await approveRevision(request(), last, { id: 'system' })).ok).toBe(true);
      pause.resume();
      expect((await sending).status).toBe(200);
      const [next] = await inQueue();
      expect((await repo().getRevision(next!))?.parentRevisionId).toBe(last);
      last = next!;
    }
  });

  it('asks nobody about their own words if the page also changes after that approval', async () => {
    await publishPage('Green.\n\nOld.\n\nQuiet.');
    const visitor = await signedIn('new');
    const waiting = await suggest(visitor, 'Green.\n\nOld.\n\nQuiet at night.');
    const html = await open(visitor);
    const pause = pauseNext(D1AccountRepository.prototype, 'standing', 1);
    const sending = send(visitor, html, { body: 'Green.\n\nOld.\n\nQuiet at night, and dark.' });
    await pause.reached;
    expect((await approveRevision(request(), waiting, { id: 'system' })).ok).toBe(true);
    await publishPage('Green and wide.\n\nOld.\n\nQuiet at night.');
    pause.resume();
    const answer = await sending;
    expect(answer.status).toBe(409);
    expect(answer.html).not.toContain('value="combine"');
    expect(formIn(answer.html)).toMatchObject({
      waiting_revision_id: '',
      body: 'Green and wide.\n\nOld.\n\nQuiet at night, and dark.',
    });
  });
});

describe('the same text on a newer page', () => {
  it('makes a version that a reviewer can approve', async () => {
    await publishPage('Green.\n\nOld.');
    const visitor = await signedIn('new');
    const first = await suggest(visitor, 'Green.\n\nMine.');
    const newer = await publishPage('Theirs.\n\nOld.');
    // For example a draft from before the edit was sent, on the page as it is now.
    const html = await open(visitor);
    const again = await send(visitor, html, { body: 'Green.\n\nMine.', waiting_revision_id: '' });
    expect(again.status).toBe(200);
    const [second] = await inQueue();
    expect(second).not.toBe(first);
    expect((await repo().getRevision(second!))?.parentRevisionId).toBe(newer);
    expect((await approveRevision(request(), second!, { id: 'system' })).ok).toBe(true);
  });
});

describe('edits that come without a form', () => {
  it('replace the waiting edit through the JSON API, and by a restore, which keeps the drafts', async () => {
    const base = await publishPage('Green.');
    const current = await publishPage('Greener.');
    await protect('elm-park');
    const visitor = await signedIn('trusted');
    await suggest(visitor, 'Shady.');
    const restored = await postForm(
      `/edit/elm-park/revisions/${base}/restore`,
      { base_revision_id: current },
      { visitor },
    );
    expect(restored.status).toBe(200);
    // No text of the editor was sent.
    expect(await restored.text()).not.toContain('data-clear-draft');
    expect(await inQueue()).toHaveLength(1);

    const result = await submitRevision(
      request(),
      revision('elm-park', topic('By a script.'), {
        author: { id: visitor.id, trustLevel: 'trusted', publishedEditCount: 0, status: 'active' },
        baseRevisionId: current,
      }),
    );
    expect(result).toMatchObject({ ok: true, status: 'pending' });
    expect(await inQueue()).toEqual([result.ok && result.revisionId]);
  });
});

describe('the questions that an edit answers', () => {
  const questions = () => new D1QuestionRepository(env.DB);

  async function ask(text: string): Promise<string> {
    const asked = await askQuestion(
      request(),
      'elm-park',
      { text, type: 'missing', section: null },
      admin,
    );
    if (asked.status !== 'stored') throw new Error(asked.status);
    return asked.id;
  }
  const isTicked = (html: string, id: string) =>
    new RegExp(`<input[^>]*name="answers_${id}"[^>]* checked`).test(html);
  const ticks = (...ids: string[]) => Object.fromEntries(ids.map((id) => [`answers_${id}`, 'yes']));
  const statusOf = async (id: string) => (await questions().find(id))?.status;

  async function answered() {
    await publishPage('Green.');
    const [pond, elm] = [await ask('Who dug the pond?'), await ask('How old is the elm?')];
    const visitor = await signedIn('new');
    const sent = await send(visitor, await open(visitor), {
      body: 'Ann dug it.',
      ...ticks(pond, elm),
    });
    expect(sent.status).toBe(200);
    return { pond, elm, visitor, first: (await inQueue())[0]! };
  }

  it('are ticked again, and close only with the version that is approved', async () => {
    const { pond, elm, visitor } = await answered();
    const html = await open(visitor);
    expect([isTicked(html, pond), isTicked(html, elm)]).toEqual([true, true]);
    // The author takes one tick away, which is a change of its own.
    const sent = await send(visitor, html, ticks(pond));
    expect(sent.status).toBe(200);
    const [second] = await inQueue();
    expect((await questions().openTickedBy(second!)).map((q) => q.id)).toEqual([pond]);
    expect((await send(visitor, await open(visitor), ticks(pond))).status).toBe(422);

    expect((await approveRevision(request(), second!, { id: 'system' })).ok).toBe(true);
    expect([await statusOf(pond), await statusOf(elm)]).toEqual(['closed', 'open']);
  });

  it('stay open if the newest version is rejected with the ones before it', async () => {
    const { pond, elm, visitor } = await answered();
    await send(visitor, await open(visitor), { body: 'Bo dug it.', ...ticks(pond) });
    await decide(await signedIn('trusted'), (await inQueue())[0]!, 'reject');
    expect(await inQueue()).toEqual([]);
    expect([await statusOf(pond), await statusOf(elm)]).toEqual(['open', 'open']);
    expect(isTicked(await open(visitor), pond)).toBe(false);
  });

  it('stay with the edit if a form that doesn’t know it sends another version', async () => {
    const { pond, elm, visitor, first } = await answered();
    const unaware = { waiting_revision_id: '', ...ticks(pond) };
    const refused = await send(visitor, await open(visitor), { ...unaware, body: 'Bo dug it.' });
    expect(refused.status).toBe(409);
    expect([isTicked(refused.html, pond), isTicked(refused.html, elm)]).toEqual([true, true]);
    // The same text has nothing to add.
    const same = await send(visitor, await open(visitor), { ...unaware, body: 'Ann dug it.' });
    expect(same.status).toBe(200);
    expect(await inQueue()).toEqual([first]);
  });
});

describe('the queries for edits that wait', () => {
  /** Runs `read`, and returns the plans of its queries on `revisions`. */
  async function plansOf(read: () => Promise<unknown>): Promise<string[]> {
    const prepare = vi.spyOn(env.DB, 'prepare');
    await read();
    const queries = prepare.mock.calls.map(([sql]) => sql).filter((q) => /revisions/.test(q));
    prepare.mockRestore();
    expect(queries).not.toEqual([]);
    const plans = [];
    for (const sql of queries) {
      const params = Math.max(
        sql.match(/\?(?!\d)/g)?.length ?? 0,
        ...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])),
      );
      const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...Array.from({ length: params }, () => null))
        .all<{ detail: string }>();
      plans.push(...results.map((row) => row.detail));
    }
    return plans;
  }
  const PENDING = 'SEARCH r USING COVERING INDEX revisions_pending (status=?)';
  const NEWER =
    'SEARCH newer USING COVERING INDEX revisions_page_author (page_slug=? AND author_id=? AND status=? AND rowid>?)';

  it('read only the edits that wait for the queue and its count', async () => {
    const all = { withoutProtected: false };
    const count = await plansOf(() => repo().countPendingRevisions(all));
    expect(count).toEqual([PENDING, 'CORRELATED SCALAR SUBQUERY 1', NEWER]);
    const queue = await plansOf(() => repo().pendingRevisions(10, all));
    expect(queue).toContain(PENDING.replace('COVERING ', ''));
    // Once, because an edit in the queue isn't replaced.
    expect(queue.filter((detail) => detail === NEWER)).toHaveLength(1);
    // It stops at the limit, because the index has the order of the queue.
    expect(queue.join()).not.toContain('TEMP B-TREE');
  });

  it('read only the edits of one page for its editor and the review of one edit', async () => {
    for (const read of [
      () => repo().waitingRevisions('elm-park'),
      () => repo().replacedBy('x'),
      () => repo().getRevisionSummary('x'),
      () => repo().pageHistory('elm-park', 10),
    ]) {
      const plans = await plansOf(read);
      expect(plans.filter((detail) => /^SCAN/.test(detail))).toEqual([]);
    }
  });
});
