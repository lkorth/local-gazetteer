import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { D1PageProtection, D1PageRepository, submitRevision } from '../src/index.js';
import { conflictsIn, formIn } from './editor-form.js';
import { ORIGIN, makeDeps, readVersion, revision, source } from './helpers.js';
import type { Visitor } from './http.js';
import { call, get, postForm, signedIn } from './http.js';

// Two people who edit the same page at once (decision 0035).

afterEach(() => vi.restoreAllMocks());

const PATH = '/edit/elm-park';
const BOTH = 'Your changes and theirs are both in the text below.';
const repo = () => new D1PageRepository(env.DB);
const request = () => makeDeps({ newId: () => crypto.randomUUID() });
const text = (...paragraphs: string[]) => paragraphs.join('\n\n');
const START = text('Green.', 'Old.', 'Quiet.');

/** Publishes the page as someone with another name for each id. */
async function publishAs(id: string, body: string, fields: Record<string, string> = {}) {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO users (id, display_name, email, trust_level, status, created_at)
     VALUES (?, ?, ?, 'trusted', 'active', '2026-01-01T00:00:00.000Z')`,
  )
    .bind(id, id, `${id}@anytown.example`)
    .run();
  const result = await submitRevision(
    request(),
    revision('elm-park', source({ title: 'Elm Park', type: 'topic', ...fields }, body), {
      author: { id, trustLevel: 'trusted', publishedEditCount: 0, status: 'active' },
    }),
  );
  if (!result.ok) throw new Error(result.errors.join());
  return result.revisionId;
}

const open = async (visitor: Visitor) => (await get(PATH, { visitor })).text();
const live = async () => {
  const page = await repo().getPage('elm-park');
  return (await readVersion(page!.currentRevisionId)).source.split('---\n\n')[1];
};

/** Sends the form of `html` with changes. */
async function send(visitor: Visitor, html: string, changes: Record<string, string>) {
  const form = { ...formIn(html), action: 'publish', ...changes };
  const response = await postForm(PATH, form, { visitor });
  return { status: response.status, html: await response.text() };
}

/** An editor that was open while Dot published another text. */
async function late(theirs: string, mine: string, base = START) {
  const first = await publishAs('Start', base);
  const visitor = await signedIn();
  const form = await open(visitor);
  const second = await publishAs('Dot', theirs);
  const answer = await send(visitor, form, { body: mine });
  return { visitor, first, second, answer };
}

const choose = (html: string, ...choices: string[]) =>
  Object.fromEntries(
    conflictsIn(html).flatMap((id, i) => (choices[i] ? [[`choice_${id}`, choices[i]]] : [])),
  );

describe('changes in different places', () => {
  it('are both in the form, which one more press publishes', async () => {
    const { visitor, second, answer } = await late(
      text('Green and wide.', 'Old.', 'Quiet.'),
      text('Green.', 'Old.', 'Quiet at night.'),
    );
    expect(answer.status).toBe(409);
    expect(answer.html).toContain('Dot changed this page while you were editing');
    expect(answer.html).toContain(BOTH);
    expect(answer.html).toContain('<h3>What Dot changed</h3>');
    expect(answer.html).toContain('<ins>Green and wide.</ins>');
    expect(answer.html).not.toContain('<ins>Quiet at night.</ins>');
    expect(answer.html).toContain(' data-unsaved data-merged');
    const both = text('Green and wide.', 'Old.', 'Quiet at night.');
    expect(formIn(answer.html)).toMatchObject({ base_revision_id: second, body: both });
    // Nobody saw the text before, so it isn't live yet.
    expect(await live()).toBe(text('Green and wide.', 'Old.', 'Quiet.'));
    expect((await send(visitor, answer.html, {})).status).toBe(303);
    expect(await live()).toBe(both);
  });

  it('have the fields of both too', async () => {
    const first = await publishAs('Start', START, { summary: 'A park.' });
    const visitor = await signedIn();
    const form = await open(visitor);
    await publishAs('Dot', START, { summary: 'A big park.' });
    const merged = await send(visitor, form, { title: 'The Elm Park', edit_summary: 'Name' });
    expect(merged.html).toContain(BOTH);
    expect(formIn(merged.html)).toMatchObject({
      title: 'The Elm Park',
      summary: 'A big park.',
      edit_summary: 'Name',
    });
    expect(formIn(merged.html).base_revision_id).not.toBe(first);
  });

  it('name everyone who changed the page, and never the author', async () => {
    const first = await publishAs('Start', START);
    const visitor = await signedIn('trusted', { id: 'u-me', name: 'Me' });
    const form = await open(visitor);
    const names = async () => {
      const { html } = await send(visitor, form, { body: text(START, 'Mine.') });
      expect(formIn(html).base_revision_id).not.toBe(first);
      return /<h2>(.*) changed this page/.exec(html)?.[1];
    };
    await publishAs('u-me', text('Zero.', START));
    expect(await names()).toBe('You');
    await publishAs('Dot', text('One.', START));
    expect(await names()).toBe('Dot');
    await publishAs('Kim', text('Two.', START));
    await publishAs('Dot', text('Three.', START));
    expect(await names()).toBe('Kim and Dot');
    await publishAs('Sam', text('Four.', START));
    expect(await names()).toMatch(/^\w+, \w+ and others$/);
  });

  it('say so if the page has everything already', async () => {
    const same = text('Green.', 'Old.', 'Quiet.', 'Same.');
    const { visitor, second, answer } = await late(same, same);
    expect(answer.html).toContain('there’s nothing left to publish');
    expect(formIn(answer.html)).toMatchObject({ base_revision_id: second, body: same });
    expect((await send(visitor, answer.html, {})).status).toBe(422);
  });

  it('give a new name to a reference that both added', async () => {
    const source = (claim: string, words: string) => `${claim}[^1]\n\n[^1]: ${words}`;
    const { answer } = await late(
      text(source('Green.', 'The sign.').replace('\n\n', '\n\nOld.\n\nQuiet.\n\n')),
      text('Green.', 'Old.', 'Quiet.[^1]', 'Loud.', '[^1]: The map.'),
    );
    // Both added a definition at the end, so the author decides about that part.
    expect(conflictsIn(answer.html)).toHaveLength(1);
    const visitor = { ...(await signedIn('new')) };
    const both = await send(visitor, answer.html, {
      ...choose(answer.html, 'both'),
      action: 'combine',
    });
    expect(both.html).toContain('so yours is <code>[^2]</code> now');
    expect(formIn(both.html).body).toContain('Quiet.[^2]');
    expect(formIn(both.html).body).toContain('[^2]: The map.');
    expect(formIn(both.html).body).toContain('[^1]: The sign.');
  });

  it('show the problems of a page that only both together have', async () => {
    const tags = (from: number) =>
      `[${Array.from({ length: 16 }, (_, i) => `tag-${from + i}`).join(', ')}]`;
    await publishAs('Start', START);
    const visitor = await signedIn();
    const form = await open(visitor);
    await publishAs('Dot', START, { tags: tags(0) });
    const merged = await send(visitor, form, { tags: tags(20).slice(1, -1) });
    expect(merged.status).toBe(409);
    expect(merged.html).toMatch(/can have at most \d+ tags/i);
    expect(merged.html).toContain('tag-0, tag-1');
    expect(merged.html).toContain('tag-35');
  });
});

describe('changes in the same place', () => {
  const theirs = text('Green and wide.', 'Old.', 'Quiet.');
  const mine = text('Green and small.', 'Old.', 'Quiet.', 'Mine.');

  it.each([
    ['theirs', text('Green and wide.', 'Old.', 'Quiet.', 'Mine.')],
    ['mine', mine],
    ['both', text('Green and wide.', 'Green and small.', 'Old.', 'Quiet.', 'Mine.')],
  ])('wait for the author, who takes %s', async (choice, result) => {
    const { visitor, first, second, answer } = await late(theirs, mine);
    expect(answer.status).toBe(409);
    expect(answer.html).toContain('You both changed the same part of the page.');
    expect(answer.html).toContain('<legend>Text at the top of the page</legend>');
    expect(answer.html).toContain('Use Dot’s version');
    expect(answer.html).toContain('>Green and wide.</li>');
    expect(answer.html).toContain('>Green and small.</li>');
    expect(answer.html).not.toContain('Choose a version first.');
    // Until then, the form is as it was sent.
    expect(formIn(answer.html)).toMatchObject({ base_revision_id: first, body: mine });

    const chosen = await send(visitor, answer.html, {
      ...choose(answer.html, choice),
      action: 'combine',
    });
    expect(chosen.status).toBe(409);
    expect(chosen.html).toContain('The text below has what you chose');
    expect(conflictsIn(chosen.html)).toEqual([]);
    expect(formIn(chosen.html)).toMatchObject({ base_revision_id: second, body: result });
    expect(await live()).toBe(theirs);
    expect((await send(visitor, chosen.html, {})).status).toBe(303);
    expect(await live()).toBe(result);
  });

  it('show the chosen text before it is live, also if the author pressed Publish', async () => {
    const { visitor, answer } = await late(theirs, mine);
    for (const action of ['publish', 'preview']) {
      const chosen = await send(visitor, answer.html, { ...choose(answer.html, 'mine'), action });
      expect(chosen.status, action).toBe(409);
      expect(chosen.html, action).toContain('The text below has what you chose');
      expect(await live(), action).toBe(theirs);
    }
  });

  it('ask again while an answer is missing, and keep the other ones', async () => {
    const { visitor, answer } = await late(
      text('Green and wide.', 'Old.', 'Quiet now.'),
      text('Green and small.', 'Old.', 'Quiet then.'),
    );
    expect(answer.html).toContain('1 of 2: Text at the top of the page');
    const choices = choose(answer.html, 'mine');
    for (const action of ['combine', 'publish']) {
      const again = await send(visitor, answer.html, { ...choices, action });
      expect(again.status).toBe(409);
      expect(again.html).toContain('At least one is missing.');
      expect(formIn(again.html)).toMatchObject({ [Object.keys(choices)[0]!]: 'mine' });
      expect(formIn(again.html).body).toBe(text('Green and small.', 'Old.', 'Quiet then.'));
    }
    const unknown = await send(visitor, answer.html, {
      ...choose(answer.html, 'mine', 'neither'),
      action: 'combine',
    });
    expect(unknown.html).toContain('At least one is missing.');
  });

  it('ask about a field with the words of the form', async () => {
    await publishAs('Start', START, { summary: 'A park.' });
    const visitor = await signedIn();
    const form = await open(visitor);
    await publishAs('Dot', START, { summary: 'A <big> park.' });
    const answer = await send(visitor, form, { summary: 'A small park.' });
    expect(answer.html).toContain('<legend>Summary</legend>');
    expect(answer.html).toContain('<p>A &lt;big&gt; park.</p>');
    const chosen = await send(visitor, answer.html, {
      ...choose(answer.html, 'theirs'),
      action: 'combine',
    });
    expect(formIn(chosen.html).summary).toBe('A <big> park.');
  });

  it('stay open through a preview, which keeps the answers', async () => {
    const { visitor, first, answer } = await late(
      text('Green and wide.', 'Old.', 'Quiet now.'),
      text('Green and small.', 'Old.', 'Quiet then.'),
    );
    const choices = choose(answer.html, 'both');
    const preview = await send(visitor, answer.html, { ...choices, action: 'preview' });
    expect(preview.status).toBe(200);
    expect(preview.html).toContain('<p>Green and small.</p>');
    expect(conflictsIn(preview.html)).toHaveLength(2);
    expect(formIn(preview.html)).toMatchObject({
      ...choices,
      base_revision_id: first,
      body: text('Green and small.', 'Old.', 'Quiet then.'),
    });
  });

  it('are asked again only where a third edit changed them', async () => {
    const { visitor, answer } = await late(
      text('Green and wide.', 'Old.', 'Quiet now.'),
      text('Green and small.', 'Old.', 'Quiet then.'),
    );
    const third = await publishAs('Kim', text('Green and wide.', 'Old.', 'Quiet always.'));
    const again = await send(visitor, answer.html, {
      ...choose(answer.html, 'mine', 'mine'),
      action: 'combine',
    });
    expect(again.status).toBe(409);
    expect(again.html).toContain('Dot and Kim changed this page');
    expect(again.html).toContain('At least one is missing.');
    const [first, second] = conflictsIn(again.html);
    expect(first).toBe(conflictsIn(answer.html)[0]);
    expect(second).not.toBe(conflictsIn(answer.html)[1]);
    expect(formIn(again.html)).toMatchObject({ [`choice_${first}`]: 'mine' });
    expect(formIn(again.html)[`choice_${second}`]).toBeUndefined();
    const chosen = await send(visitor, again.html, {
      [`choice_${second}`]: 'both',
      action: 'combine',
    });
    expect(formIn(chosen.html)).toMatchObject({
      base_revision_id: third,
      body: text('Green and small.', 'Old.', 'Quiet always.', 'Quiet then.'),
    });
  });

  it('ask about a third edit after the author saw the result', async () => {
    const { visitor, answer } = await late(theirs, mine);
    const chosen = await send(visitor, answer.html, {
      ...choose(answer.html, 'mine'),
      action: 'combine',
    });
    const third = text('Green and wide.', 'Old.', 'Quiet always.');
    await publishAs('Kim', third);
    const again = await send(visitor, chosen.html, {});
    expect(again.status).toBe(409);
    expect(again.html).toContain('Kim changed this page');
    expect(await live()).toBe(third);
  });

  it('keep the text and the answers when something else goes wrong', async () => {
    const { visitor, first, answer } = await late(theirs, mine);
    const choices = choose(answer.html, 'both');
    const kept = { ...choices, base_revision_id: first, body: mine };
    const form = { ...formIn(answer.html), ...choices, action: 'combine' };
    const post = async (changes: Record<string, string>, as: Visitor | null = visitor) => {
      const response = await postForm(PATH, { ...form, ...changes }, { visitor: as });
      return { status: response.status, html: await response.text() };
    };
    const signedOut = await post({}, null);
    expect(signedOut.status).toBe(401);
    expect(formIn(signedOut.html)).toMatchObject(kept);
    const otherSession = await post({ csrf: 'old' });
    expect(otherSession.status).toBe(403);
    expect(formIn(otherSession.html)).toMatchObject(kept);
    const invalid = await post({ title: '' });
    expect(invalid.status).toBe(422);
    expect(formIn(invalid.html)).toMatchObject({ ...kept, title: '' });

    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(D1PageRepository.prototype, 'getPage').mockRejectedValue(new Error('down'));
    const headers = { cookie: visitor.cookie, origin: ORIGIN, accept: 'text/html' };
    const body = new URLSearchParams({ ...form, csrf: visitor.csrf });
    const response = await call(new Request(`${ORIGIN}${PATH}`, { method: 'POST', headers, body }));
    const failed = { status: response.status, html: await response.text() };
    vi.restoreAllMocks();
    expect(failed.status).toBe(500);
    expect(formIn(failed.html)).toMatchObject(kept);
    // The button for the choices isn't in that form.
    expect(failed.html).toContain('then press Preview to use your choices');
    // Each of these forms goes on where the author was.
    for (const { html } of [signedOut, otherSession, failed])
      expect((await send(visitor, html, { action: 'combine' })).html).toContain(
        'The text below has what you chose',
      );
  });

  it('go on after the page gets protected or the author loses the role', async () => {
    const { visitor, answer } = await late(theirs, mine);
    await signedIn('moderator');
    const protection = new D1PageProtection(env.DB);
    await protection.change((await protection.find('elm-park'))!, true, {
      actorId: 'u-moderator',
      reason: 'A test',
      region: null,
      now: new Date(),
      newId: () => crypto.randomUUID(),
    });
    await env.DB.prepare("UPDATE users SET trust_level = 'new' WHERE id = ?")
      .bind(visitor.id)
      .run();
    const chosen = await send(visitor, answer.html, {
      ...choose(answer.html, 'mine'),
      action: 'combine',
    });
    expect(chosen.html).toContain('The text below has what you chose');
    expect(chosen.html).toContain('Every change to this page needs approval');
    const sent = await send(visitor, chosen.html, {});
    expect(sent.status).toBe(200);
    expect(sent.html).toContain('Your edit is waiting for review');
    expect(await live()).toBe(theirs);
  });

  it('keep the text of someone who gets suspended', async () => {
    const { visitor, answer } = await late(theirs, mine);
    await env.DB.prepare("UPDATE users SET status = 'suspended' WHERE id = ?")
      .bind(visitor.id)
      .run();
    const refused = await send(visitor, answer.html, {
      ...choose(answer.html, 'mine'),
      action: 'combine',
    });
    expect(refused.status).toBe(401);
    expect(formIn(refused.html).body).toBe(mine);
  });

  it('keep nothing else that has the name of a choice', async () => {
    const { visitor, answer } = await late(theirs, mine);
    const [id = ''] = conflictsIn(answer.html);
    const { html } = await send(visitor, answer.html, {
      title: '',
      [`choice_${id}`]: 'mine',
      choice_made_up: 'mine',
      [`choice_${id}x`]: 'mine',
      [`choice_${'9'.repeat(500)}`]: 'mine',
      'choice_title-00000000': 'other',
    });
    expect([...html.matchAll(/name="(choice_[^"]*)"/g)].map(([, name]) => name)).toEqual([
      `choice_${id}`,
    ]);
  });

  it('say which reference can have the wrong source after the choices', async () => {
    const { visitor, answer } = await late(
      text('One.[^1]', 'Two!', '[^1]: Theirs.', 'Three.', 'Four!'),
      text('One.[^1]', 'Two?', 'Three.', 'Four?', '[^1]: Mine.'),
      text('One.[^1]', 'Two.', 'Three.', 'Four.'),
    );
    const chosen = await send(visitor, answer.html, {
      ...choose(answer.html, 'theirs', 'mine'),
      action: 'combine',
    });
    expect(chosen.html).toContain('<p>Check <code>[^1]</code>. Your choices put together');
  });

  it('say which reference lost its source', async () => {
    const base = text('Green.', 'Old.', 'Quiet.');
    const { visitor, answer } = await late(
      text('Green.[^2]', 'Old.', 'Quiet.', '[^2]: The sign.'),
      text('Green.', 'Old.', 'Quiet.[^3]', 'More.', '[^3]: The map.'),
      base,
    );
    const ids = conflictsIn(answer.html);
    expect(ids).toHaveLength(1);
    const chosen = await send(visitor, answer.html, {
      ...choose(answer.html, 'mine'),
      action: 'combine',
    });
    expect(chosen.html).toContain('no longer says where <code>[^2]</code> comes from');
  });
});

describe('two people who write the same new page', () => {
  it('decide about the text, and share the rest', async () => {
    const visitor = await signedIn();
    const form = await open(visitor);
    await publishAs('Dot', 'Theirs.');
    const answer = await send(visitor, form, { title: 'Elm Park', type: 'topic', body: 'Mine.' });
    expect(answer.status).toBe(409);
    expect(formIn(answer.html)).toMatchObject({ base_revision_id: '', body: 'Mine.' });
    const chosen = await send(visitor, answer.html, {
      ...choose(answer.html, 'both'),
      action: 'combine',
    });
    expect(formIn(chosen.html).body).toBe('Theirs.\n\nMine.');
    expect((await send(visitor, chosen.html, {})).status).toBe(303);
  });
});

describe('a version that the form can’t have started from', () => {
  it('shows nothing of an edit that never went live', async () => {
    const first = await publishAs('Start', START);
    const other = await signedIn('new', { id: 'u-other' });
    await send(other, await open(other), { body: 'A secret plan.' });
    const [waiting] = await repo().pendingRevisions(1, { withoutProtected: false });
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO audit_log (id, action, target, created_at, actor_id) VALUES ('a', 'revision.reject', ?, 'x', 'system')",
      ).bind(waiting!.id),
      env.DB.prepare("UPDATE revisions SET status = 'rejected' WHERE id = ?").bind(waiting!.id),
    ]);
    const visitor = await signedIn();
    const form = await open(visitor);
    for (const base of [waiting!.id, 'no-such-version']) {
      const answer = await send(visitor, form, { base_revision_id: base, body: 'Mine.' });
      expect(answer.status).toBe(409);
      expect(answer.html).not.toContain('secret plan');
      expect(answer.html).toContain('Someone else changed this page');
      expect(formIn(answer.html)).toMatchObject({ base_revision_id: first, body: 'Mine.' });
    }
  });
});

describe('an edit that waits while the page moves on', () => {
  async function waitingEdit(theirs: string, mine: string) {
    const first = await publishAs('Start', START);
    const visitor = await signedIn('new');
    expect((await send(visitor, await open(visitor), { body: mine })).status).toBe(200);
    const second = await publishAs('Dot', theirs);
    return { visitor, first, second };
  }

  it('opens with the changes of both', async () => {
    const { visitor, second } = await waitingEdit(
      text('Green and wide.', 'Old.', 'Quiet.'),
      text('Green.', 'Old.', 'Quiet at night.'),
    );
    const html = await open(visitor);
    expect(html).toContain('Dot changed this page after you sent your edit');
    expect(html).toContain(BOTH);
    expect(html).not.toContain('role="alert"');
    const body = text('Green and wide.', 'Old.', 'Quiet at night.');
    expect(formIn(html)).toMatchObject({ base_revision_id: second, body });
    expect((await send(visitor, html, {})).status).toBe(200);
    const waiting = await repo().pendingRevisions(9, { withoutProtected: false });
    expect(waiting.map(({ parentRevisionId }) => parentRevisionId)).toEqual([second]);
  });

  it('opens with the choice, and replaces the edit after that', async () => {
    const mine = text('Green and small.', 'Old.', 'Quiet.');
    const { visitor, first, second } = await waitingEdit(
      text('Green and wide.', 'Old.', 'Quiet.'),
      mine,
    );
    const html = await open(visitor);
    expect(html).not.toContain('role="alert"');
    expect(formIn(html)).toMatchObject({ base_revision_id: first, body: mine });
    // Publishing the same text says what has to happen first.
    const unchanged = await send(visitor, html, {});
    expect(unchanged.status).toBe(409);
    expect(conflictsIn(unchanged.html)).toHaveLength(1);
    const chosen = await send(visitor, html, { ...choose(html, 'mine'), action: 'combine' });
    expect(chosen.html).toContain('then publish it again');
    expect(formIn(chosen.html).base_revision_id).toBe(second);
    expect((await send(visitor, chosen.html, {})).status).toBe(200);
    const waiting = await repo().pendingRevisions(9, { withoutProtected: false });
    expect(waiting).toHaveLength(1);
    expect(waiting[0]?.parentRevisionId).toBe(second);
  });
});
