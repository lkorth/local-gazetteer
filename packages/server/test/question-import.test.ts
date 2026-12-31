import type { Question } from '@local-gazetteer/core';
import { questionPath } from '@local-gazetteer/core';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublishDeps } from '../src/index.js';
import {
  D1AnswerRepository,
  D1QuestionRepository,
  answerQuestion,
  askQuestion,
  changeQuestion,
  importQuestions,
  renderQueued,
  submitRevision,
} from '../src/index.js';
import { admin, makeDeps, queueRows, revision, source, waitingKeys } from './helpers.js';
import { get, signedIn } from './http.js';

// A list of questions that a script of an instance imports (decision 0027).

afterEach(() => vi.restoreAllMocks());

const deps = (overrides: Partial<PublishDeps> = {}) =>
  makeDeps({ newId: () => crypto.randomUUID(), now: () => new Date(), ...overrides });

const run = (list: string, authorId = 'system', use: PublishDeps = deps()) =>
  importQuestions(env.DB, use, { source: list, authorId });

const PARK_TEXT = 'A park.\n\n## The pond\n\nDucks.\n';

async function publish(slug: string, body = PARK_TEXT): Promise<void> {
  const fields = { title: slug, type: 'topic' };
  const result = await submitRevision(deps(), revision(slug, source(fields, body)));
  if (!result.ok) throw new Error(result.errors.join('; '));
}

const LIST = `- page: elm-park
  type: missing
  section: The pond
  text: Who dug the pond?
- page: elm-park
  type: source
  text: Who says that it's a park?
- page: old-mill
  type: memories
  text: Did you work at the mill?
`;

const stored = async () =>
  (
    await env.DB.prepare(
      'SELECT page_slug, author_id, text, type, section, status FROM questions ORDER BY created_at DESC, id DESC',
    ).all()
  ).results;
const count = async () => (await stored()).length;

const find = async (text: string): Promise<Question> => {
  const id = await env.DB.prepare('SELECT id FROM questions WHERE text = ?')
    .bind(text)
    .first<string>('id');
  const question = await new D1QuestionRepository(env.DB).find(id ?? '');
  if (!question) throw new Error(`Nobody asked "${text}"`);
  return question;
};

/** The page as it is stored. The copy at the edge stays, because the tests purge nothing. */
const storedPage = async (slug: string) =>
  (await (await env.CONTENT.get(`html/${slug}.html`))?.text()) ?? '';

const html = async (path: string) => (await get(path)).text();

describe('an import that can’t run', () => {
  it('names every problem and writes nothing', async () => {
    await publish('elm-park');
    const list = `${LIST}- page: elm-park
  type: mising
  section: The lake
  text: Who dug the pond?
`;
    await expect(run(list)).rejects.toThrow(
      `The list of questions has problems, so nothing was imported:
- line 8: no page has the slug "old-mill": fix the slug or add the page
- line 12: there is no type "mising": use one of missing, source, wrong, memories
- line 13: the page "elm-park" has no section "The lake": write the heading as the page shows it, or leave the section out
- line 14: line 4 asks the same about this page: remove one of the questions`,
    );
    await expect(run('- page: elm-park\n  text: Who: me?\n')).rejects.toThrow(
      /nothing was imported:\n- line 2: this isn't valid YAML/,
    );
    expect(await count()).toBe(0);
    expect(await waitingKeys()).toEqual([]);
  });

  it('names a text that is far too long, and sends it nowhere', async () => {
    await publish('elm-park');
    const lengths: number[] = [];
    const db = {
      prepare: (sql: string) => ({
        bind: (...values: unknown[]) => {
          lengths.push(...values.map((value) => String(value).length));
          return env.DB.prepare(sql).bind(...values);
        },
      }),
    } as unknown as D1Database;
    const use = deps({ questions: new D1QuestionRepository(db) });
    const list = `- page: elm-park\n  type: missing\n  text: ${'long '.repeat(500_000)}\n- page: ${'p'.repeat(5000)}\n  type: missing\n  text: Who?\n`;
    await expect(run(list, 'system', use)).rejects.toThrow(
      '- line 3: the text has 2499999 characters, and 500 fit: shorten it\n- line 4: no page has',
    );
    expect(lengths.length).toBeGreaterThan(0);
    expect(Math.max(...lengths)).toBeLessThan(1000);
    expect(await count()).toBe(0);
  });

  it('checks the sections with the names that the entries have now', async () => {
    await publish('elm-park', '## In [[areas/old-town]]\n');
    const use = deps();
    const [area, ...others] = use.vocabulary.areas;
    if (!area) throw new Error('no area');
    const renamed = { ...use.vocabulary, areas: [{ ...area, name: 'Mill End' }, ...others] };
    const list = '- page: elm-park\n  type: missing\n  section: In Mill End\n  text: Who?\n';
    await expect(run(list, 'system', use)).rejects.toThrow('has no section "In Mill End"');
    const fresh = { ...use, loadVocabulary: () => Promise.resolve(renamed) };
    expect(await run(list, 'system', fresh)).toEqual({ added: 1, skipped: 0 });
  });

  it('refuses the description page of an entry that is no longer in use', async () => {
    const fields = { title: 'Old Town', type: 'description' };
    await submitRevision(deps(), revision('areas/old-town', source(fields, 'Old.\n')));
    const list = '- page: areas/old-town\n  type: missing\n  text: How old is it?\n';
    await env.DB.prepare("UPDATE vocabulary SET status = 'retired' WHERE slug = 'old-town'").run();
    await expect(run(list)).rejects.toThrow('no page has the slug "areas/old-town"');
  });

  it('refuses an account whose questions would not be open at once', async () => {
    await publish('elm-park');
    await publish('old-mill');
    await signedIn('new');
    await signedIn('trusted', { status: 'suspended' });
    await expect(run(LIST, 'nobody')).rejects.toThrow('There is no account "nobody"');
    for (const id of ['u-new', 'u-trusted'])
      await expect(run(LIST, id)).rejects.toThrow(`"${id}" would not be open at once`);
    expect(await count()).toBe(0);
  });
});

describe('an import', () => {
  it('puts the questions on the site as open ones, the first of the file first', async () => {
    await publish('elm-park');
    await publish('old-mill', 'A mill.\n');
    expect(await run(LIST)).toEqual({ added: 3, skipped: 0 });
    const own = { author_id: 'system', status: 'open' };
    expect(await stored()).toEqual([
      {
        ...own,
        page_slug: 'elm-park',
        type: 'missing',
        section: 'The pond',
        text: 'Who dug the pond?',
      },
      {
        ...own,
        page_slug: 'elm-park',
        type: 'source',
        section: null,
        text: "Who says that it's a park?",
      },
      {
        ...own,
        page_slug: 'old-mill',
        type: 'memories',
        section: null,
        text: 'Did you work at the mill?',
      },
    ]);
    const list = await html('/questions');
    expect(list.indexOf('Who dug the pond?')).toBeLessThan(list.indexOf('Did you work at'));
  });

  it('leaves the pages to the queue, and the next job renders and purges them', async () => {
    await publish('elm-park');
    await publish('old-mill');
    const use = deps();
    await run(LIST, 'system', use);
    // Nobody holds them, so any request can take them at once.
    const waits = { attempts: 0, retry_at: 0 };
    expect(await queueRows()).toEqual([
      { key: 'html/elm-park.html', ...waits },
      { key: 'html/old-mill.html', ...waits },
    ]);
    expect(use.purger.calls).toEqual([]);
    expect(await storedPage('elm-park')).not.toContain('Who dug the pond?');

    expect(await renderQueued(use)).toBe(0);
    expect(use.purger.calls.flat()).toEqual(
      expect.arrayContaining(['path:/elm-park', 'path:/old-mill']),
    );
    expect(await storedPage('elm-park')).toContain('Who dug the pond?');
    expect(await storedPage('old-mill')).toContain('Did you work at the mill?');
  });

  it('names nobody as the author for the system account', async () => {
    await publish('elm-park');
    await publish('old-mill');
    await signedIn('trusted', { name: 'Dot' });
    await run(LIST.split('- page: old-mill')[0] ?? '');
    await run(LIST, 'u-trusted');
    const page = async (text: string) => html(questionPath((await find(text)).id));
    const imported = await page('Who dug the pond?');
    expect(imported).toContain('<dt>Asked</dt><dd><time');
    expect(imported).not.toMatch(/Asked by|System/);
    expect(await page('Did you work at the mill?')).toContain('<dt>Asked by</dt><dd>Dot, <time');
  });
});

describe('a second import', () => {
  it('adds only what is new, whatever happened to the others', async () => {
    await publish('elm-park');
    const moderator = await signedIn('moderator');
    const visitor = await signedIn('trusted');
    const ask = (text: string) => `- page: elm-park\n  type: missing\n  text: ${text}\n`;
    const texts = ['Open?', 'Answered?', 'Duplicate?', 'Hidden?', 'Withdrawn?'];
    const list = texts.map(ask).join('');
    await run(list, visitor.id);

    const edit = revision('elm-park', source({ title: 'Elm Park', type: 'topic' }, 'New.\n'), {
      questionIds: [(await find('Answered?')).id],
    });
    expect(await submitRevision(deps(), edit)).toMatchObject({ status: 'published' });
    for (const [text, step, actorId] of [
      ['Duplicate?', 'close-duplicate', moderator.id],
      ['Hidden?', 'hide', moderator.id],
      ['Withdrawn?', 'withdraw', visitor.id],
    ] as const) {
      const by = { actorId, reason: 'Private', region: null };
      expect(await changeQuestion(deps(), await find(text), step, by)).toMatchObject({
        status: 'changed',
      });
    }
    const before = await stored();
    expect(before.map(({ status }) => status)).toEqual([
      'open',
      'closed',
      'closed',
      'hidden',
      'withdrawn',
    ]);

    // Another account changes nothing about that, and neither do spaces or another type.
    expect(await run(list)).toEqual({ added: 0, skipped: 5 });
    expect(await stored()).toEqual(before);
    const changed = list.replace('Open?', '"  Open? "').replaceAll('missing', 'wrong');
    expect(await run(changed + ask('Another one?'))).toEqual({ added: 1, skipped: 5 });
  });

  it('skips a question that a visitor asked before', async () => {
    await publish('elm-park');
    const visitor = await signedIn('trusted');
    const details = { text: 'Who dug the pond?', type: 'wrong', section: null } as const;
    const author = { ...admin, id: visitor.id, trustLevel: 'trusted' } as const;
    await askQuestion(deps(), 'elm-park', details, author);
    expect(await run('- page: elm-park\n  type: missing\n  text: Who dug the pond?\n')).toEqual({
      added: 0,
      skipped: 1,
    });
  });

  it('works after the page lost the section of a question', async () => {
    await publish('elm-park');
    await publish('old-mill');
    await run(LIST);
    await publish('elm-park', 'No headings anymore.\n');
    expect(await run(LIST)).toEqual({ added: 0, skipped: 3 });
  });

  it('adds the rest after a stop in the middle, and no page is forgotten', async () => {
    await publish('elm-park');
    await publish('old-mill');
    const use = deps();
    const insert = use.questions.insert.bind(use.questions);
    vi.spyOn(use.questions, 'insert')
      .mockImplementationOnce(insert)
      .mockRejectedValueOnce(new Error('the connection is gone'));
    await expect(run(LIST, 'system', use)).rejects.toThrow('the connection is gone');
    expect(await count()).toBe(1);
    expect(await waitingKeys()).toEqual(['html/elm-park.html']);

    expect(await run(LIST)).toEqual({ added: 2, skipped: 1 });
    expect(await waitingKeys()).toEqual(['html/elm-park.html', 'html/old-mill.html']);
  });

  it('skips questions that wait, were rejected, or whose page is gone', async () => {
    await publish('elm-park');
    const fields = { title: 'Old Town', type: 'description' };
    await submitRevision(deps(), revision('areas/old-town', source(fields, 'Old.\n')));
    await env.DB.prepare(
      `INSERT INTO questions (id, page_slug, author_id, text, type, status, created_at)
       VALUES (?1 || '1', 'elm-park', 'system', 'Waiting?', 'missing', 'waiting', '2026-01-01'),
         (?1 || '2', 'elm-park', 'system', 'Rejected?', 'missing', 'rejected', '2026-01-01')`,
    )
      .bind('0'.repeat(31))
      .run();
    const list = `- { page: areas/old-town, type: missing, text: "How old?" }
- { page: elm-park, type: missing, text: "Waiting?" }
- { page: elm-park, type: missing, text: "Rejected?" }
`;
    expect(await run(list)).toEqual({ added: 1, skipped: 2 });
    await env.DB.prepare("UPDATE vocabulary SET status = 'retired' WHERE slug = 'old-town'").run();
    expect(await run(list)).toEqual({ added: 0, skipped: 3 });
  });

  it('finds a closed question again that has characters nobody sees', async () => {
    await publish('elm-park');
    const list = '- page: elm-park\n  type: missing\n  text: "Who \u200e dug?"\n';
    await run(list);
    const by = { actorId: 'system', reason: '', region: null };
    await changeQuestion(deps(), await find('Who dug?'), 'close-duplicate', by);
    expect(await run(list)).toEqual({ added: 0, skipped: 1 });
  });
});

describe('a change during an import', () => {
  /** Runs an import, and does `work` after its first question is stored. */
  const during = async (work: () => Promise<unknown>, authorId = 'u-trusted') => {
    const use = deps();
    const insert = use.questions.insert.bind(use.questions);
    vi.spyOn(use.questions, 'insert').mockImplementationOnce(async (...args) => {
      const outcome = await insert(...args);
      await work();
      return outcome;
    });
    return run(LIST, authorId, use);
  };
  const setUser = (change: string) =>
    env.DB.prepare(`UPDATE users SET ${change} WHERE id = 'u-trusted'`).run();
  const statuses = async () => (await stored()).map(({ status }) => status);

  it.each([
    ['a suspension', "status = 'suspended'", "status = 'active'"],
    ['a lower role', "trust_level = 'new'", "trust_level = 'trusted'"],
  ])('stops after %s, and the next run adds the rest', async (_, change, back) => {
    await publish('elm-park');
    await publish('old-mill');
    await signedIn('trusted');
    await expect(during(() => setUser(change))).rejects.toThrow(
      'The import added 1 and stopped at "Who says that it\'s a park?": The questions of the account "u-trusted" would not be open at once.',
    );
    expect(await statuses()).toEqual(['open']);
    await setUser(back);
    expect(await run(LIST, 'u-trusted')).toEqual({ added: 2, skipped: 1 });
    expect(await statuses()).toEqual(['open', 'open', 'open']);
  });

  it('goes on after a higher role', async () => {
    await publish('elm-park');
    await publish('old-mill');
    await signedIn('trusted');
    expect(await during(() => setUser("trust_level = 'moderator'"))).toEqual({
      added: 3,
      skipped: 0,
    });
    expect(await statuses()).toEqual(['open', 'open', 'open']);
  });

  it('stops at a page that is gone', async () => {
    await publish('elm-park');
    const fields = { title: 'Old Town', type: 'description' };
    await submitRevision(deps(), revision('areas/old-town', source(fields, 'Old.\n')));
    const use = deps();
    const insert = use.questions.insert.bind(use.questions);
    vi.spyOn(use.questions, 'insert').mockImplementationOnce(async (...args) => {
      const outcome = await insert(...args);
      await env.DB.prepare(
        "UPDATE vocabulary SET status = 'retired' WHERE slug = 'old-town'",
      ).run();
      return outcome;
    });
    const list = `- { page: elm-park, type: missing, text: "Who?" }
- { page: areas/old-town, type: missing, text: "How old?" }
`;
    await expect(run(list, 'system', use)).rejects.toThrow(
      'The import added 1 and stopped at "How old?": its page is not on the site anymore.',
    );
    expect(await count()).toBe(1);
  });

  it.each(['system', 'u-trusted'])(
    'adds nothing twice if %s imports the same list',
    async (other) => {
      await publish('elm-park');
      await publish('old-mill');
      await signedIn('trusted');
      expect(
        await during(async () => {
          expect(await run(LIST, other)).toEqual({ added: 2, skipped: 1 });
          const by = { actorId: 'system', reason: '', region: null };
          const question = await find('Did you work at the mill?');
          expect(await changeQuestion(deps(), question, 'close-duplicate', by)).toMatchObject({
            status: 'changed',
          });
        }, 'system'),
      ).toEqual({ added: 1, skipped: 2 });
      expect(await count()).toBe(3);
    },
  );

  it('still lets someone ask again what another person asked', async () => {
    await publish('elm-park');
    await signedIn('trusted');
    const details = { text: 'Who?', type: 'missing', section: null } as const;
    await askQuestion(deps(), 'elm-park', details, admin);
    const author = { ...admin, id: 'u-trusted', trustLevel: 'trusted' } as const;
    expect(await askQuestion(deps(), 'elm-park', details, author)).toMatchObject({
      status: 'stored',
    });
  });
});

describe('thousands of questions', () => {
  const PAGES = 300;
  const QUESTIONS = 3000;

  /** The database, and how many rows its queries read. */
  function counted() {
    let read = 0;
    const statement = (inner: D1PreparedStatement): D1PreparedStatement =>
      ({
        inner,
        bind: (...values: unknown[]) => statement(inner.bind(...values)),
        all: async () => {
          const result = await inner.all();
          read += result.meta.rows_read;
          return result;
        },
        first: async (column?: string) => {
          const result = await inner.all<Record<string, unknown>>();
          read += result.meta.rows_read;
          const row = result.results[0] ?? null;
          return column === undefined ? row : (row?.[column] ?? null);
        },
      }) as unknown as D1PreparedStatement;
    const db = {
      prepare: (sql: string) => statement(env.DB.prepare(sql)),
      batch: async (statements: (D1PreparedStatement | { inner: D1PreparedStatement })[]) => {
        // The statements of the render queue come from the real database.
        const results = await env.DB.batch(statements.map((s) => ('inner' in s ? s.inner : s)));
        for (const { meta } of results) read += meta.rows_read;
        return results;
      },
    } as unknown as D1Database;
    const during = async <T>(work: () => Promise<T>) => {
      const before = read;
      const result = await work();
      return { result, read: read - before };
    };
    return { db, during };
  }

  /** Pages without a render, because rendering them all takes long. */
  async function addPages() {
    const at = '2026-01-01T00:00:00.000Z';
    const numbers = JSON.stringify(Array.from({ length: PAGES }, (_, i) => i));
    await env.DB.batch([
      env.DB.prepare('PRAGMA defer_foreign_keys = true'),
      env.DB.prepare(
        `INSERT INTO pages (slug, title, type, current_revision_id, created_at, updated_at)
         SELECT 'page-' || value, 'Page', 'topic', 'r-' || value, ?2, ?2 FROM json_each(?1)`,
      ).bind(numbers, at),
      env.DB.prepare(
        `INSERT INTO revisions (id, page_slug, author_id, source, status, created_at)
         SELECT 'r-' || value, 'page-' || value, 'system', ?3, 'published', ?2 FROM json_each(?1)`,
      ).bind(numbers, at, source({ title: 'Page', type: 'topic' }, PARK_TEXT)),
    ]);
  }

  it(
    'go in together, and no query then goes through all of them',
    { timeout: 120_000 },
    async () => {
      await addPages();
      const list = Array.from(
        { length: QUESTIONS },
        (_, i) =>
          `- page: page-${i % PAGES}\n  type: missing\n  section: The pond\n  text: Question ${i}?\n`,
      ).join('');
      const { db, during } = counted();
      const use = deps({ questions: new D1QuestionRepository(db) });
      const first = await during(() => run(list, 'system', use));
      expect(first.result).toEqual({ added: QUESTIONS, skipped: 0 });
      // A few for each question, however many the account has already.
      expect(first.read / QUESTIONS).toBeLessThan(40);
      expect(await waitingKeys()).toHaveLength(PAGES);
      const second = await during(() => run(list, 'system', use));
      expect(second.result).toEqual({ added: 0, skipped: QUESTIONS });
      expect(second.read / QUESTIONS).toBeLessThan(20);

      const answered = await find('Question 7?');
      await answerQuestion(deps(), answered, 'Ann did.', admin, { render: false });
      // A second answer, and one to a closed question, change neither the number nor the list.
      await answerQuestion(deps(), answered, 'Or Ben.', admin, { render: false });
      const closed = await find('Question 8?');
      await answerQuestion(deps(), closed, 'Ann.', admin, { render: false });
      const answeredNow = await find('Question 8?');
      const by = { actorId: 'system', reason: '', region: null };
      await changeQuestion(deps(), answeredNow, 'close-answered', by, { render: false });
      const counting = await during(() => use.questions.countNeedingEdit());
      expect(counting.result).toBe(1);
      expect(counting.read).toBeLessThan(20);
      const listing = await during(() =>
        use.questions.listOpen({ needsEdit: true }, { limit: 31 }),
      );
      expect(listing.result.map(({ id }) => id)).toEqual([answered.id]);
      expect(listing.read).toBeLessThan(20);

      // Neither the answers on other pages nor those that nobody sees cost anything.
      await env.DB.prepare(
        `INSERT INTO question_answers (id, author_id, text, question_id, status, created_at)
       SELECT printf('%032x', value), 'system', 'Answer ' || value,
         IIF(value < 500, ?2, ?3), IIF(value < 500, 'rejected', 'published'), '2026-01-01'
       FROM json_each(?1)`,
      )
        .bind(
          JSON.stringify(Array.from({ length: 1000 }, (_, i) => i)),
          answered.id,
          (await find('Question 9?')).id,
        )
        .run();
      const answers = new D1AnswerRepository(db);
      const onPage = await during(() => answers.onPage(answered.pageSlug));
      expect(onPage.result.get(answered.id)?.map(({ text }) => text)).toEqual([
        'Ann did.',
        'Or Ben.',
      ]);
      expect(onPage.read).toBeLessThan(60);
    },
  );
});
