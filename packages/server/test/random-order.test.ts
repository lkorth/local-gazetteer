import { env } from 'cloudflare:workers';
import type { AnswerStep, QuestionStep, Vocabulary } from '@local-gazetteer/core';
import {
  allTargets,
  describedEntry,
  findEntry,
  photoFilePaths,
  photoPath,
  routesFor,
} from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublishDeps, VocabularyDeps } from '../src/index.js';
import {
  D1AccountRepository,
  D1PageRepository,
  D1AnswerRepository,
  D1QuestionRepository,
  D1RenderQueue,
  D1VocabularyRepository,
  LocalCachePurger,
  R2HtmlStore,
  VocabularyConflictError,
  approveRevision,
  answerQuestion,
  askQuestion,
  changeAnswer,
  changeQuestion,
  moveEntry,
  rebuildAll,
  renderQueued,
  renderTarget,
  retireEntry,
  saveEntry,
  submitRevision,
} from '../src/index.js';
import { changeDisplayName } from '../src/display-name.js';
import { serveStatic } from '../src/serve.js';
import { D1SiteRebuild, continueRebuild } from '../src/site-rebuild.js';
import { ORIGIN, admin, makeDeps, revision, source, waitingKeys } from './helpers.js';

// Several requests at once, in a random order (decision 0016). Every call to D1, R2 and the
// edge cache waits for its turn, and one call runs at a time. A random number generator
// decides whose turn it is, which calls fail and which requests stop halfway. A seed
// therefore always gives the same run.
//
// When all requests have ended, every page that is not the same as a fresh render from the
// database must be in the queue. Then the queue is rendered a few times, first while some
// pages still fail, and at the end every page must be the same.
//
// To run other seeds, from packages/server:
//   VITE_RENDER_SEEDS=100-400 pnpm exec vitest run test/random-order.test.ts

// Vitest passes on the variables whose name starts with VITE_.
const settings = (import.meta as unknown as { env: Record<string, string | undefined> }).env;
const [firstSeed = 1, lastSeed = 8] = (settings.VITE_RENDER_SEEDS ?? '1-8').split('-').map(Number);
const SEEDS = Array.from({ length: lastSeed - firstSeed + 1 }, (_, i) => firstSeed + i);

/** Numbers from 0 to 1, always the same ones for a seed (mulberry32). */
function randomNumbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class InjectedError extends Error {}

/** One request. */
interface Actor {
  /** How often it gets its turn, compared with others. */
  weight: number;
  /** Its Worker stops at this call. */
  stopsAt: number;
  calls: number;
  stopped: boolean;
  stop: () => void;
}

type Kind = 'd1' | 'r2' | 'purge' | 'edge';

class World {
  readonly random: () => number;
  /** The entry that about half of the requests are about, so that they get in each other's way. */
  readonly busy: string;
  /** How likely a call fails. */
  failing: Record<Kind, number>;
  /** Storage keys that R2 always refuses to write. */
  broken = new Set<string>();
  /** Revisions of description pages that did not have the name of their entry. */
  readonly wrongTitles: string[] = [];
  private readonly checked = new Set<string>();
  private readonly databases = new WeakMap<Actor, D1Database>();
  steps = 0;
  private ids = 0;
  private parked: { actor: Actor; go: () => void }[] = [];
  private finished = () => {};
  readonly edge = new Map<string, { text: string; location: string | null }>();

  constructor(seed: number) {
    this.random = randomNumbers(seed);
    this.busy = this.pick(DESCRIPTIONS);
    this.failing = {
      d1: this.pick([0, 0, 0, 0.02]),
      r2: this.pick([0, 0, 0.05, 0.4]),
      purge: this.pick([0, 0, 0.3, 1]),
      edge: 0,
    };
    // As many as it takes for the store to count R2 as down, or one.
    const count = this.pick([0, 0, 1, 7]);
    while (this.broken.size < count) this.broken.add(`html/${this.pick(BREAKABLE)}.html`);
  }

  pick<T>(from: readonly T[]): T {
    return from[Math.floor(this.random() * from.length)] as T;
  }

  pickSlug(from: readonly string[]): string {
    return this.random() < 0.5 ? this.busy : this.pick(from);
  }

  /** Waits for the turn of the actor, and makes the call while every other call waits. */
  async call<T>(actor: Actor, kind: Kind, make: () => Promise<T>): Promise<T> {
    await new Promise<void>((go) => {
      if (!actor.stopped) this.parked.push({ actor, go });
    });
    try {
      if (++actor.calls === actor.stopsAt) {
        // It stops before or after the call took effect, and never gets the answer.
        if (this.random() < 0.5) await make();
        actor.stop();
        return await new Promise<never>(() => {});
      }
      if (this.random() < this.failing[kind]) throw new InjectedError(`${kind} failed`);
      return await make();
    } finally {
      this.finished();
    }
  }

  /** Runs the requests until all of them have ended or stopped. */
  async run(requests: ((actor: Actor) => Promise<unknown>)[], mayStop: boolean): Promise<void> {
    let left = requests.length;
    const outcomes = requests.map((request) => {
      let stop = () => {};
      const stopped = new Promise<void>((resolve) => (stop = resolve));
      const actor: Actor = {
        weight: this.pick([1, 1, 0.2, 0.03]),
        stopsAt: mayStop && this.random() < 0.25 ? 1 + Math.floor(this.random() * 60) : 0,
        calls: 0,
        stopped: false,
        // The call that waits for this never ends, so the next turn starts here.
        stop: () => {
          actor.stopped = true;
          this.parked = this.parked.filter((p) => p.actor !== actor);
          stop();
          this.finished();
        },
      };
      return Promise.race([request(actor), stopped]).finally(() => left--);
    });
    const all = Promise.all(outcomes);
    // A request can fail long before the others end.
    all.catch(() => {});
    while (left > 0) {
      // Lets every request go on to its next call.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (this.parked.length === 0) continue;
      let at = this.random() * this.parked.reduce((sum, p) => sum + p.actor.weight, 0);
      let index = this.parked.findIndex((p) => (at -= p.actor.weight) < 0);
      if (index < 0) index = this.parked.length - 1;
      const [next] = this.parked.splice(index, 1);
      const finished = new Promise<void>((resolve) => (this.finished = resolve));
      this.steps++;
      next?.go();
      await finished;
    }
    await all;
  }

  /** Dependencies whose every call waits for its turn. */
  deps(actor: Actor): PublishDeps {
    const db = this.database(actor);
    const html = this.store(actor);
    const purger = new LocalCachePurger(this.cache(actor), ORIGIN);
    return {
      ...makeDeps(),
      repo: new D1PageRepository(db),
      questions: new D1QuestionRepository(db),
      answers: new D1AnswerRepository(db),
      queue: new D1RenderQueue(db),
      loadVocabulary: () => new D1VocabularyRepository(db).load(),
      html,
      purger: {
        purgeTags: async (tags) => {
          await this.call(actor, 'purge', async () => {});
          await purger.purgeTags(tags);
        },
      },
      onPurgeError: () => {},
      // A few hundred calls take longer than a request may hold its pages.
      now: () => new Date(Date.parse('2026-06-01T12:00:00.000Z') + this.steps * 1000),
      newId: () => `id-${String(++this.ids).padStart(5, '0')}`,
    };
  }

  store(actor: Actor): R2HtmlStore {
    const r2 = <T>(make: () => Promise<T>) => this.call(actor, 'r2', make);
    const bucket = {
      head: (key: string) => r2(() => env.CONTENT.head(key)),
      get: (key: string) => r2(() => env.CONTENT.get(key)),
      list: (options: R2ListOptions) => r2(() => env.CONTENT.list(options)),
      put: (...args: Parameters<R2Bucket['put']>) =>
        r2(() => {
          if (this.broken.has(args[0])) throw new InjectedError(`${args[0]} is broken`);
          return env.CONTENT.put(...args);
        }),
    } as unknown as R2Bucket;
    return new R2HtmlStore(bucket, () => this.call(actor, 'edge', async () => {}));
  }

  /** One for each request, because a batch takes only the statements of its own database. */
  database(actor: Actor): D1Database {
    const database = this.databases.get(actor) ?? this.wrapDatabase(actor);
    this.databases.set(actor, database);
    return database;
  }

  private wrapDatabase(actor: Actor): D1Database {
    const d1 = <T>(make: () => Promise<T>) => this.call(actor, 'd1', make);
    const originals = new WeakMap<object, D1PreparedStatement>();
    const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
      const wrapped = {
        bind: (...values: unknown[]) => wrap(statement.bind(...values)),
        all: () => d1(() => statement.all()),
        run: () => d1(() => statement.run()),
        first: () => d1(() => statement.first()),
      } as unknown as D1PreparedStatement;
      originals.set(wrapped, statement);
      return wrapped;
    };
    return {
      prepare: (sql: string) => wrap(env.DB.prepare(sql)),
      batch: (statements: D1PreparedStatement[]) =>
        d1(async () => {
          const results = await env.DB.batch(statements.map((s) => originals.get(s) ?? s));
          await this.checkTitles();
          return results;
        }),
    } as unknown as D1Database;
  }

  /** Every new revision of a description page has the name that its entry has at that moment. */
  async checkTitles(): Promise<void> {
    const { results } = await env.DB.prepare(
      `SELECT p.current_revision_id AS id, p.slug, p.title, v.name FROM pages p
       LEFT JOIN vocabulary v ON v.path || '/' || v.slug = p.slug AND v.status = 'active'
       WHERE p.type = 'description'`,
    ).all<{ id: string; slug: string; title: string; name: string | null }>();
    for (const { id, slug, title, name } of results) {
      if (this.checked.has(id)) continue;
      this.checked.add(id);
      if (title !== name) this.wrongTitles.push(`${slug} got "${title}", not "${name}"`);
    }
  }

  cache(actor: Actor): Cache {
    const edge = <T>(make: () => T) => this.call(actor, 'edge', async () => make());
    return {
      match: async () => undefined,
      put: async (key: Request, response: Response) => {
        const text = await response.text();
        const copy = { text, location: response.headers.get('location') };
        await edge(() => void this.edge.set(new URL(key.url).pathname, copy));
      },
      delete: (key: Request) => edge(() => this.edge.delete(new URL(key.url).pathname)),
    } as unknown as Cache;
  }
}

const routes = routesFor(testConfig);
const PAGES = ['elm-park', 'diner', 'inn', 'fair'];
const DESCRIPTIONS = ['areas/old-town', 'types/park', 'events/festival', 'tags/dogs'];
const ENTRIES = [...DESCRIPTIONS, 'areas/riverside', 'types/restaurant', 'types/food-and-drink'];

/** Pages that many requests write. */
const BREAKABLE = [
  ...PAGES,
  ...ENTRIES,
  ...['index', 'recent', 'areas', 'types', 'events', 'tags', 'tags/breakfast'],
];

const vocabularyNow = () => new D1VocabularyRepository(env.DB).load();

/** The text of a page, with random values for everything that other pages show. */
function text(world: World, slug: string, vocabulary: Vocabulary): string | null {
  const pick = world.pick.bind(world);
  const links = [...PAGES, ...DESCRIPTIONS, 'nowhere'].filter(
    (link) => world.random() < (link === world.busy ? 0.7 : 0.3),
  );
  const body = `Text ${Math.floor(world.random() * 1000)}. ${links.map((l) => `[[${l}]]`).join(' ')}`;
  const tags = `[${['dogs', 'breakfast', 'new-tag'].filter(() => world.random() < 0.4).join(', ')}]`;
  if (DESCRIPTIONS.includes(slug)) {
    // The form of the editor fills in the name.
    const name = describedEntry(vocabulary, slug)?.entry.name;
    if (name === undefined) return null;
    const fields = { title: name, type: 'description' };
    return source(slug.startsWith('tags/') ? fields : { ...fields, tags }, body);
  }
  const title = `${slug} ${pick(['One', 'Two', 'Three'])}`;
  if (slug === 'fair')
    return source({ title, type: 'event', event_categories: pick(['[festival]', '[]']) }, body);
  return source(
    {
      title,
      type: 'place',
      place_type: pick(['park', 'restaurant']),
      area: pick(['old-town', 'riverside']),
      tags,
      ...(pick([true, false]) ? { location: '{ lat: 40.001, lng: -100.002 }' } : {}),
    },
    body,
  );
}

/** The account behind `admin`, with a session, because only its owner changes a name. */
const AUTHOR = { id: admin.id, displayName: '', trustLevel: 'admin', status: 'active' } as const;
const AUTHOR_SESSION = 'session-of-the-author';

const NEWCOMER = { ...admin, trustLevel: 'new' } as const;

/** One random request, as `(actor) => work`. */
async function randomRequest(world: World): Promise<(actor: Actor) => Promise<unknown>> {
  const kind = world.pick([
    ...(['publish', 'publish', 'publish', 'publish', 'approve', 'approve'] as const),
    ...(['vocabulary', 'vocabulary', 'vocabulary', 'name', 'rebuild', 'drain'] as const),
    ...(['start', 'start', 'job'] as const),
    ...(['ask', 'question', 'question', 'reply', 'reply', 'answer', 'answer'] as const),
  ]);
  const slug = world.pickSlug([...PAGES, ...DESCRIPTIONS]);
  if (kind === 'publish')
    return async (actor) => {
      const deps = world.deps(actor);
      const vocabulary = (await deps.loadVocabulary?.()) as Vocabulary;
      const src = text(world, slug, vocabulary);
      const questionIds = await openQuestions(world, slug);
      if (src) await submitRevision({ ...deps, vocabulary }, revision(slug, src, { questionIds }));
    };
  if (kind === 'ask')
    return async (actor) => {
      await askQuestion(world.deps(actor), slug, newQuestion(world), admin);
    };
  if (kind === 'reply') return (actor) => answerRandomQuestion(world, actor);
  if (kind === 'answer') return (actor) => changeRandomAnswer(world, actor);
  if (kind === 'question') return (actor) => changeRandomQuestion(world, actor);
  if (kind === 'approve') {
    // The edit waits for review since before the others started.
    const vocabulary = await vocabularyNow();
    const src = text(world, slug, vocabulary);
    const setup = makeDeps({ vocabulary, newId: () => crypto.randomUUID() });
    const questionIds = await openQuestions(world, slug);
    const waiting = { author: NEWCOMER, questionIds };
    const edit = src && (await submitRevision(setup, revision(slug, src, waiting)));
    return async (actor) => {
      const deps = world.deps(actor);
      const loaded = (await deps.loadVocabulary?.()) as Vocabulary;
      if (edit && edit.ok)
        await approveRevision({ ...deps, vocabulary: loaded }, edit.revisionId, admin);
    };
  }
  if (kind === 'name') {
    // The account that wrote every page.
    const name = `Name ${Math.floor(world.random() * 3)}`;
    return async (actor) => {
      const session = { account: AUTHOR, idHash: AUTHOR_SESSION };
      await changeDisplayName(world.database(actor), world.deps(actor), session, name, null);
    };
  }
  if (kind === 'vocabulary') return (actor) => changeVocabulary(world, actor);
  if (kind === 'rebuild') return (actor) => rebuildAll(world.deps(actor));
  if (kind === 'start') return (actor) => startRebuild(world, actor);
  if (kind === 'job') return (actor) => runJob(world, actor);
  return (actor) => renderQueued(world.deps(actor), { early: world.random() < 0.5 });
}

/** What an admin does with the button. */
async function startRebuild(world: World, actor: Actor): Promise<void> {
  const deps = world.deps(actor);
  const rebuild = new D1SiteRebuild(world.database(actor));
  const by = { actorId: admin.id, region: null, look: 'x', now: deps.now() };
  await rebuild.start((await rebuild.find())?.run ?? '', { ...by, newId: deps.newId });
  await runJob(world, actor);
}

const PHOTO = 'a'.repeat(32);
/** Pages that are newer than a restored database: a listing that is empty now, and a hidden photo. */
const FROM_LATER = ['html/events/meeting.html', `html${photoPath(PHOTO)}.html`];

/** Storage and the edge keep what they got after the moment that the database goes back to. */
async function restoreDatabase(world: World): Promise<void> {
  const at = '2026-05-01T00:00:00.000Z';
  await env.DB.prepare(
    `INSERT INTO photos (id, uploader_id, description, caption, width, height, widths, type,
       bytes, status, created_at, published_at)
     VALUES (?, 'system', 'A map', '', 10, 10, '[320]', 'image/png', 1, 'hidden', ?, ?)`,
  )
    .bind(PHOTO, at, at)
    .run();
  const version = world.pick([1, 900]);
  for (const key of FROM_LATER) {
    await makeDeps().html.put(key, { html: 'from later', etag: 'x', cacheTags: [], version });
    world.edge.set(key.slice('html'.length, -'.html'.length), {
      text: 'from later',
      location: null,
    });
  }
  for (const path of photoFilePaths(PHOTO)) world.edge.set(path, { text: 'file', location: null });
}

/** Carries on a rebuild in parts, with a random end. */
const runJob = (world: World, actor: Actor, deps = world.deps(actor)) =>
  continueRebuild(world.database(actor), deps, {
    time: 1,
    limit: world.pick([5, 500]),
    clock: () => 0,
  });

const newQuestion = (world: World) =>
  ({ text: `Question ${world.steps}?`, type: 'missing', section: null }) as const;

/** Some of the questions that are open now. Most are closed or hidden when the edit goes live. */
async function openQuestions(world: World, slug: string): Promise<string[]> {
  const { questions } = await makeDeps().questions.openOnPage(slug);
  return questions.flatMap(({ id }) => (world.random() < 0.5 ? [id] : []));
}

/** A decision about a question that is open at the start of the request. */
async function changeRandomQuestion(world: World, actor: Actor): Promise<void> {
  const deps = world.deps(actor);
  const found = await deps.questions.latest({ limit: 10 });
  const question = found.find(() => world.random() < 0.3) ?? found[0];
  const steps: Partial<Record<string, readonly QuestionStep[]>> = {
    open: ['hide', 'withdraw', 'close-duplicate', 'close-answered', 'close-unanswerable'],
    closed: ['reopen', 'hide'],
    hidden: ['show'],
  };
  const step = world.pick(steps[question?.status ?? ''] ?? []);
  if (!question || !step) return;
  await changeQuestion(deps, question, step, { actorId: admin.id, reason: 'x', region: null });
}

/** An answer in plain words, by someone whose answers wait or go live at once. */
async function answerRandomQuestion(world: World, actor: Actor): Promise<void> {
  const deps = world.deps(actor);
  const found = await deps.questions.latest({ limit: 10 });
  const question = found.find(({ status }) => status === 'open' && world.random() < 0.5);
  const author = world.pick([admin, admin, NEWCOMER]);
  if (question) await answerQuestion(deps, question, `Answer ${world.steps}`, author);
}

/** A decision about an answer in the state that it has at the start of the request. */
async function changeRandomAnswer(world: World, actor: Actor): Promise<void> {
  const deps = world.deps(actor);
  // `NEWCOMER` is the same account, so these are also the answers that wait and were rejected.
  const found = await deps.answers.latest({ limit: 10 }, admin.id);
  const answer = found.find(() => world.random() < 0.4) ?? found[0];
  const steps: Partial<Record<string, readonly AnswerStep[]>> = {
    waiting: ['approve', 'approve', 'reject', 'withdraw'],
    published: ['hide', 'withdraw'],
    hidden: ['show'],
    rejected: ['show'],
  };
  const step = world.pick(steps[answer?.status ?? ''] ?? []);
  if (!answer || !step) return;
  await changeAnswer(deps, answer, step, { actorId: admin.id, reason: 'x', region: null });
}

/** A reader whose copy of a page comes to the edge late. */
function slowReader(world: World): (actor: Actor) => Promise<unknown> {
  const path = world.pick(['/', '/recent', `/${world.pickSlug([...PAGES, ...ENTRIES])}`]);
  return async (actor) => {
    actor.weight = world.pick([0.1, 0.03, 0.01]);
    // It does not stop halfway: the copy that it stored could then stay for a day, which
    // decision 0016 accepts.
    actor.stopsAt = 0;
    const work: Promise<unknown>[] = [];
    const deps = { routes, cacheOrigin: ORIGIN, html: world.store(actor) };
    const waitUntil = (promise: Promise<unknown>) => work.push(promise);
    const cache = world.cache(actor);
    await serveStatic(new Request(`${ORIGIN}${path}`), { ...deps, cache, waitUntil });
    await Promise.all(work);
  };
}

/** What an admin page does: one change, and then the first part of the queue. */
async function changeVocabulary(world: World, actor: Actor): Promise<void> {
  const publish = world.deps(actor);
  const vocabulary = new D1VocabularyRepository(world.database(actor));
  const loaded = await vocabulary.loadForChange();
  const found = findEntry(loaded.vocabulary, world.pickSlug(ENTRIES));
  if (!found) return;
  const { entry } = found;
  const version = (await vocabulary.version(entry)) ?? '';
  const deps: VocabularyDeps = {
    publish: { ...publish, vocabulary: loaded.vocabulary },
    vocabulary,
    version: loaded.version,
  };
  const change = { actorId: admin.id, now: publish.now(), newId: publish.newId };
  const kind = world.pick(['rename', 'rename', 'rename', 'retire', 'replace', 'move'] as const);
  if (kind === 'rename' || found.retired) {
    const name = `${entry.slug} ${world.pick(['A', 'B', 'C'])}`;
    await saveEntry(deps, found, { ...entry, name }, version, change);
  } else if (kind === 'move') await moveEntry(deps, entry, world.pick(['up', 'down']), change);
  else {
    const other = { 'areas/old-town': 'riverside', 'types/park': 'restaurant' };
    const slug = `${entry.kind === 'area' ? 'areas' : 'types'}/${entry.slug}`;
    const replacement = kind === 'replace' ? other[slug as keyof typeof other] : undefined;
    // An entry with others under it, or that replaces another one, is refused.
    if (entry.kind === 'group') return;
    await retireEntry(deps, found, replacement ?? null, version, change);
  }
  await renderQueued(deps.publish);
}

/** Errors that a request can end with. Anything else is a bug in the engine or in this test. */
function isExpected(error: unknown): boolean {
  if (error instanceof VocabularyConflictError || error instanceof InjectedError) return true;
  if (error instanceof AggregateError) return error.errors.every(isExpected);
  return /kept coming between|failed too often|cache purge failed/.test(String(error));
}

async function runSeed(seed: number): Promise<void> {
  const world = new World(seed);
  const vocabulary = await vocabularyNow();
  const setup = makeDeps({ vocabulary, newId: () => crypto.randomUUID() });
  for (const slug of [...PAGES, ...DESCRIPTIONS]) {
    const src = (slug === world.busy || world.random() < 0.7) && text(world, slug, vocabulary);
    if (!src) continue;
    await submitRevision(setup, revision(slug, src), { render: false });
    for (const text of ['Who?', 'When?', 'Why?', 'Where?'].filter(() => world.random() < 0.5))
      await askQuestion(setup, slug, { ...newQuestion(world), text }, admin, { render: false });
    for (const question of (await setup.questions.openOnPage(slug)).questions)
      if (world.random() < 0.4)
        await answerQuestion(setup, question, 'Ann.', world.pick([admin, NEWCOMER]), {
          render: false,
        });
  }
  await new D1AccountRepository(env.DB).createSession({
    idHash: AUTHOR_SESSION,
    accountId: AUTHOR.id,
    csrfToken: 'x',
    createdAt: '2026-06-01T00:00:00.000Z',
    expiresAt: '2100-01-01T00:00:00.000Z',
  });
  await rebuildAll(setup);
  await world.checkTitles();
  // Readers have opened every page.
  for (const { key } of await setup.html.list('html/')) {
    const page = await setup.html.get(key);
    const path = key.slice('html'.length, -'.html'.length);
    if (page)
      world.edge.set(path === '/index' ? '/' : path, {
        text: page.html,
        location: page.redirect ?? null,
      });
  }

  // The database went back to an earlier state, and two rebuilds overlap.
  const isRestored = world.random() < 0.5;
  if (isRestored) await restoreDatabase(world);
  const requests: ((actor: Actor) => Promise<unknown>)[] = [];
  if (isRestored) for (let i = 0; i < 2; i++) requests.push((actor) => startRebuild(world, actor));
  const count = 4 + Math.floor(world.random() * 5);
  for (let i = 0; i < count; i++) requests.push(await randomRequest(world));
  for (let i = 0; i < 3; i++) requests.push(slowReader(world));
  await world.run(
    requests.map((request) => async (actor: Actor) => {
      try {
        await request(actor);
      } catch (error) {
        if (!isExpected(error)) throw error;
      }
    }),
    world.random() < 0.5,
  );

  expect(world.wrongTitles).toEqual([]);
  const waiting = await waitingKeys();
  // A rebuild that goes on removes the pages without a source in its last step.
  const isRebuilding = await new D1SiteRebuild(env.DB).isRunning();
  const isRebuilt = (await new D1SiteRebuild(env.DB).find())?.step === 'done';
  const lost = (await oldPages(world)).filter(
    ({ key, isGone }) =>
      !waiting.includes(key) &&
      !(isRebuilding && isGone) &&
      // Only a rebuild knows that these are old.
      !(isRestored && !isRebuilt && FROM_LATER.includes(key)),
  );
  expect(lost, 'old pages that are not in the queue').toEqual([]);

  // Only the broken pages still fail, and the scheduled job runs a few times.
  world.failing = { d1: 0, r2: 0, purge: 0, edge: 0 };
  let day = 0;
  // Both starts can have failed.
  if (isRestored && !isRebuilt && !isRebuilding)
    await world.run([(actor) => startRebuild(world, actor)], false);
  const drain = async (runs: number) => {
    for (let i = 0; i < runs && (i === 0 || (await waitingKeys()).length); i++) {
      const days = ++day;
      const isRunning = () => new D1SiteRebuild(env.DB).isRunning();
      const job = () =>
        world.run([(actor) => runJob(world, actor, later(world.deps(actor), days))], false);
      do await job();
      while (await isRunning());
      // If many broken pages of edits were due, the first job took storage for down and stopped
      // before the pages of the rebuild. A minute later, the broken pages wait for their next turn.
      await job();
      await world.run([(actor) => renderQueued(later(world.deps(actor), days))], false);
    }
  };
  await drain(4);
  expect((await waitingKeys()).filter((key) => !world.broken.has(key))).toEqual([]);
  world.broken.clear();
  await drain(3);
  expect(await waitingKeys()).toEqual([]);
  expect(await oldPages(world)).toEqual([]);
  expect(world.wrongTitles).toEqual([]);
  await expectNames();
}

const later = (deps: PublishDeps, days: number): PublishDeps => {
  const { now } = deps;
  return { ...deps, now: () => new Date(now().getTime() + days * 48 * 60 * 60 * 1000) };
};

interface OldPage {
  key: string;
  where: string;
  /** True if the database gives no page now. */
  isGone: boolean;
}

/** The pages whose stored copy, or copy at the edge, is not what the database gives now. */
async function oldPages(world: World): Promise<OldPage[]> {
  const store = new R2HtmlStore(env.CONTENT);
  const vocabulary = await vocabularyNow();
  const deps = makeDeps({ vocabulary });
  const targets = new Map(
    allTargets(routes, vocabulary, await deps.repo.listPages(), []).map((t) => [
      routes.targetKey(t),
      t,
    ]),
  );
  for (const { key } of await store.list('html/')) {
    const path = key.slice('html'.length, -'.html'.length);
    const target = routes.targetFromPath(path === '/index' ? '/' : path);
    if (target && !targets.has(key)) targets.set(key, target);
  }
  const old: OldPage[] = [];
  for (const [key, target] of targets) {
    const redirect = routes.replacementPath(target, vocabulary);
    const fresh = redirect === null ? await renderTarget(deps, target) : '';
    const isGone = fresh === null;
    const stored = await store.get(key);
    if ((stored?.redirect ?? null) !== redirect || (stored?.html ?? null) !== fresh)
      old.push({ key, where: 'storage', isGone });
    const copy = world.edge.get(routes.targetPath(target));
    const files = target.kind === 'photo' ? photoFilePaths(target.id) : [];
    if (files.some((path) => world.edge.has(path)))
      old.push({ key, where: 'the files at the edge', isGone });
    if (copy && (copy.location !== redirect || copy.text !== fresh))
      old.push({ key, where: 'the edge', isGone });
  }
  return old;
}

/** Every description page has the name of its entry. */
async function expectNames(): Promise<void> {
  const vocabulary = await vocabularyNow();
  for (const page of await makeDeps().repo.listPages()) {
    const name = describedEntry(vocabulary, page.slug)?.entry.name;
    if (name !== undefined) expect(page.title).toBe(name);
  }
}

describe('requests in a random order leave no old page that nobody repairs', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it.each(SEEDS)('seed %i', (seed) => runSeed(seed), 60_000);
});
