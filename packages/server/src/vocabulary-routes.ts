import type {
  EntryForm,
  EntryKind,
  FoundEntry,
  GazetteerConfig,
  PageLink,
  PageSummary,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  EMPTY_ENTRY_FORM,
  chosenDefaults,
  descriptionSlug,
  entryFromForm,
  findEntry,
  formFromEntry,
  retireProblems,
} from '@local-gazetteer/core';
import type { EntryView } from '@local-gazetteer/render';
import {
  NO_REPLACEMENT,
  TAGS_PATH,
  VOCABULARY_PATH,
  renderDefaults,
  renderEntry,
  renderMessage,
  renderTags,
  renderVocabulary,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import { mayManageTags, mayManageVocabulary } from './accounts.js';
import { field } from './auth-routes.js';
import { createPublishDeps } from './deps.js';
import { edgeCache } from './edit-routes.js';
import { renderQueued } from './publish.js';
import type { AppCtx, AppEnv } from './session.js';
import { appContext, csrfMatches, page, redirectToSignIn, requestRegion } from './session.js';
import { ENTRY_PARAM, NEW_PARAM } from './slug-param.js';
import type { VocabularyDeps } from './vocabulary-admin.js';
import {
  addEntries,
  moveEntry,
  pagesNaming,
  retireEntry,
  saveEntry,
  storageSlugOf,
} from './vocabulary-admin.js';
import type { VocabularyChange } from './vocabulary-repository.js';
import { D1VocabularyRepository, VocabularyConflictError } from './vocabulary-repository.js';

type Problem = { status: 401 | 403 | 409 | 422; errors: string[] };

const CONFLICT: Problem = {
  status: 409,
  errors: [
    'Someone else changed this while you had it open. Your text is still here. Check it against the current list, then save again.',
  ],
};

/** Pages that name a tag, shown to help a moderator decide. */
const MAX_EXAMPLES = 5;

/**
 * The admin pages for the vocabulary (decision 0010). Moderators manage the tags.
 * Every other kind is for admins only.
 */
export function registerVocabularyRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  app.use(`${VOCABULARY_PATH}/*`, async (c, next) => {
    const session = c.get('session');
    // A form that a signed-out admin sends comes back with its text (`formProblem`).
    if (!session) return c.req.method === 'POST' ? next() : redirectToSignIn(c);
    const allowed = isTagPath(c.req.path) ? mayManageTags : mayManageVocabulary;
    if (!allowed(session.account)) return notAllowed(c, config);
    return next();
  });

  app.get(VOCABULARY_PATH, async (c) => {
    const { publish } = await vocabularyDeps(c, config);
    const [pages, waiting] = await Promise.all([
      publish.repo.listPages(),
      publish.queue.count(publish.now()),
    ]);
    return page(
      c,
      renderVocabulary(await appContext(c, config), {
        vocabulary: publish.vocabulary,
        uses: pagesNaming(pages),
        pages,
        waiting,
      }),
    );
  });

  app.get(TAGS_PATH, (c) => tagsPage(c, config));

  // Approve or reject a proposed tag with one press. The tag's own page has the other choices.
  app.post(TAGS_PATH, async (c) => {
    const body = await c.req.parseBody();
    if (formProblem(c, body.csrf)) return c.redirect(TAGS_PATH, 303);
    const deps = await vocabularyDeps(c, config);
    const [decision, slug = ''] = field(body.decide).split(' ');
    const storageSlug = descriptionSlug('tags', slug);
    const found = findEntry(deps.publish.vocabulary, storageSlug);
    // Another moderator decided first. The page shows what became of the tag.
    if (found?.unapproved?.status !== 'proposed') return c.redirect(TAGS_PATH, 303);
    const { entry } = found;
    const version = (await deps.vocabulary.version(entry)) ?? '';
    if (decision === 'approve') {
      const form = formFromEntry(entry);
      const result = entryFromForm('tag', form, deps.publish.vocabulary, entry.slug);
      if (!result.ok)
        return tagsPage(
          c,
          config,
          result.errors.map((e) => `${entry.name}: ${e}`),
        );
      await succeeds(saveEntry(deps, found, result.entry, version, changeBy(c)));
    } else if (decision === 'reject')
      await succeeds(retireEntry(deps, found, null, version, changeBy(c)));
    // The next proposed tag matters more than the one that is done, so no anchor.
    await renderQueued((await vocabularyDeps(c, config)).publish);
    return c.redirect(TAGS_PATH, 303);
  });

  // The buttons on the overview hold no text, so a problem only shows the page again.
  app.post(`${VOCABULARY_PATH}/move`, async (c) => {
    const form = await c.req.parseBody();
    if (formProblem(c, form.csrf)) return c.redirect(VOCABULARY_PATH, 303);
    const deps = await vocabularyDeps(c, config);
    const [direction, storageSlug = ''] = field(form.move).split(' ');
    const found = findEntry(deps.publish.vocabulary, storageSlug);
    if (!found || found.retired || (direction !== 'up' && direction !== 'down'))
      return c.redirect(VOCABULARY_PATH, 303);
    // After a conflict, the page shows the current order, and the admin can press again.
    await succeeds(moveEntry(deps, found.entry, direction, changeBy(c)));
    return finish(c, config, storageSlug);
  });

  app.post(`${VOCABULARY_PATH}/render`, async (c) => {
    const form = await c.req.parseBody();
    if (!formProblem(c, form.csrf))
      await renderQueued((await vocabularyDeps(c, config)).publish, { early: true });
    return c.redirect(form.list === TAGS_PATH ? TAGS_PATH : VOCABULARY_PATH, 303);
  });

  app.get(`${VOCABULARY_PATH}/defaults`, async (c) => {
    const { publish } = await vocabularyDeps(c, config);
    const view = { vocabulary: publish.vocabulary, chosen: new Set<string>(), errors: [] };
    return page(c, renderDefaults(await appContext(c, config), view));
  });

  app.post(`${VOCABULARY_PATH}/defaults`, async (c) => {
    const form = await c.req.parseBody({ all: true });
    const chosen = new Set([form.slug ?? []].flat().filter((s) => typeof s === 'string'));
    const deps = await vocabularyDeps(c, config);
    const { vocabulary } = deps.publish;
    const show = async (problem: Problem) => {
      const vocabulary = await shownVocabulary(c, config, deps, problem);
      const view = { vocabulary, chosen, errors: problem.errors };
      return page(c, renderDefaults(await appContext(c, config), view), problem.status);
    };
    const problem = formProblem(c, form.csrf);
    if (problem) return show(problem);
    const result = chosenDefaults(vocabulary, chosen);
    if (!result.ok) return show({ status: 422, errors: result.errors });
    if (!(await succeeds(addEntries(deps, result.entries, changeBy(c))))) return show(CONFLICT);
    return finish(c, config, storageSlugOf(result.entries[0] ?? { kind: 'group', slug: '' }));
  });

  app.get(`${VOCABULARY_PATH}/new/${NEW_PARAM}`, async (c) => {
    const { publish } = await vocabularyDeps(c, config);
    return page(
      c,
      renderEntry(await appContext(c, config), {
        ...NEW_ENTRY,
        kind: c.req.param('kind') as EntryKind,
        form: EMPTY_ENTRY_FORM,
        vocabulary: publish.vocabulary,
      }),
    );
  });

  app.post(`${VOCABULARY_PATH}/new/${NEW_PARAM}`, async (c) => {
    const kind = c.req.param('kind') as EntryKind;
    const body = await c.req.parseBody();
    const form = readForm(body);
    const deps = await vocabularyDeps(c, config);
    const { vocabulary } = deps.publish;
    const show = async (problem: Problem) => {
      const vocabulary = await shownVocabulary(c, config, deps, problem);
      const view: EntryView = { ...NEW_ENTRY, kind, form, vocabulary, errors: problem.errors };
      return page(c, renderEntry(await appContext(c, config), view), problem.status);
    };
    const problem = formProblem(c, body.csrf);
    if (problem) return show(problem);
    const result = entryFromForm(kind, form, vocabulary, null);
    if (!result.ok) return show({ status: 422, errors: result.errors });
    if (!(await succeeds(addEntries(deps, [result.entry], changeBy(c))))) return show(CONFLICT);
    return finish(c, config, storageSlugOf(result.entry));
  });

  app.get(`${VOCABULARY_PATH}/${ENTRY_PARAM}`, async (c) => {
    const view = await entryView(await vocabularyDeps(c, config), c.req.param('entry'));
    return view ? page(c, renderEntry(await appContext(c, config), view)) : c.notFound();
  });

  app.post(`${VOCABULARY_PATH}/${ENTRY_PARAM}`, async (c) => {
    const body = await c.req.parseBody();
    const form = readForm(body);
    return changeEntry(c, config, body, {
      kept: (errors) => ({ form, errors }),
      check: (vocabulary, { entry }) => {
        const result = entryFromForm(entry.kind, form, vocabulary, entry.slug);
        return result.ok ? { ok: true, value: result.entry } : { ok: false, errors: result.errors };
      },
      apply: (deps, before, entry, version) => saveEntry(deps, before, entry, version, changeBy(c)),
    });
  });

  app.post(`${VOCABULARY_PATH}/${ENTRY_PARAM}/retire`, async (c) => {
    const body = await c.req.parseBody();
    const chosen = field(body.replacement);
    const replacement = chosen === NO_REPLACEMENT ? null : chosen;
    return changeEntry(c, config, body, {
      kept: (errors) => ({ replacement: chosen, retireErrors: errors }),
      check: (vocabulary, { entry }) => {
        const errors =
          replacement === ''
            ? ['Choose an option from “Replacement”.']
            : retireProblems(vocabulary, entry, replacement);
        return errors.length ? { ok: false, errors } : { ok: true, value: replacement };
      },
      apply: (deps, before, value, version) =>
        retireEntry(deps, before, value, version, changeBy(c)),
    });
  });
}

interface EntryChange<T> {
  /** What the page shows again after a problem: the admin's input and the errors. */
  kept: (errors: string[]) => Partial<EntryView>;
  check: (
    vocabulary: Vocabulary,
    found: FoundEntry,
  ) => { ok: true; value: T } | { ok: false; errors: string[] };
  apply: (deps: VocabularyDeps, found: FoundEntry, value: T, version: string) => Promise<void>;
}

/** Runs one of the two forms on the page of an entry. */
async function changeEntry<T>(
  c: AppCtx,
  config: GazetteerConfig,
  body: Record<string, unknown>,
  change: EntryChange<T>,
) {
  const storageSlug = c.req.param('entry') ?? '';
  const version = field(body.version);
  const deps = await vocabularyDeps(c, config);
  const { vocabulary } = deps.publish;
  const found = findEntry(vocabulary, storageSlug);
  if (!found) return c.notFound();

  const show = async ({ status, errors }: Problem) => {
    const conflict = status === 409;
    const view = await entryView(conflict ? await vocabularyDeps(c, config) : deps, storageSlug);
    if (!view) return c.notFound();
    // After a conflict, the form carries the current version, so a second save goes through.
    // After any other problem it keeps its own, so a change in between is still noticed.
    const shown = { ...view, ...change.kept(errors), ...(conflict ? {} : { version }) };
    return page(c, renderEntry(await appContext(c, config), shown), status);
  };
  const problem = formProblem(c, body.csrf);
  if (problem) return show(problem);
  if (version !== (await deps.vocabulary.version(found.entry))) return show(CONFLICT);
  const checked = change.check(vocabulary, found);
  if (!checked.ok) return show({ status: 422, errors: checked.errors });
  if (!(await succeeds(change.apply(deps, found, checked.value, version)))) return show(CONFLICT);
  return finish(c, config, storageSlug);
}

/** The vocabulary for a form with a problem: read again after a conflict. */
async function shownVocabulary(
  c: AppCtx,
  config: GazetteerConfig,
  deps: VocabularyDeps,
  problem: Problem,
): Promise<Vocabulary> {
  const current = problem.status === 409 ? await vocabularyDeps(c, config) : deps;
  return current.publish.vocabulary;
}

/** The pages under the admin path that a moderator may use. */
function isTagPath(path: string): boolean {
  return (
    path === TAGS_PATH ||
    path.startsWith(`${TAGS_PATH}/`) ||
    path === `${VOCABULARY_PATH}/new/tag` ||
    // Renders pages that wait already, and changes nothing else.
    path === `${VOCABULARY_PATH}/render`
  );
}

async function tagsPage(c: AppCtx, config: GazetteerConfig, errors: readonly string[] = []) {
  const { publish } = await vocabularyDeps(c, config);
  const [pages, waiting] = await Promise.all([
    publish.repo.listPages(),
    publish.queue.count(publish.now()),
  ]);
  const proposed = (publish.vocabulary.unapprovedTags ?? []).filter((t) => t.status === 'proposed');
  const view = {
    vocabulary: publish.vocabulary,
    uses: pagesNaming(pages),
    waiting,
    examples: new Map(
      proposed.map((t) => [descriptionSlug('tags', t.slug), examplesOf(pages, t.slug)]),
    ),
    errors,
  };
  return page(c, renderTags(await appContext(c, config), view), errors.length ? 422 : 200);
}

function examplesOf(pages: readonly PageSummary[], tag: string): PageLink[] {
  return pages
    .filter((p) => p.tags.includes(tag))
    .slice(0, MAX_EXAMPLES)
    .map(({ slug, title }) => ({ slug, title }));
}

const NEW_ENTRY = { entry: null, version: '', uses: 0, errors: [] } as const;

/** The page of an entry as it is stored, or null for an unknown entry. */
async function entryView(deps: VocabularyDeps, storageSlug: string): Promise<EntryView | null> {
  const { vocabulary, repo } = deps.publish;
  const found = findEntry(vocabulary, storageSlug);
  if (!found) return null;
  const { entry, retired, unapproved } = found;
  const [version, pages] = await Promise.all([deps.vocabulary.version(entry), repo.listPages()]);
  return {
    kind: entry.kind,
    entry,
    ...(retired ? { retired } : {}),
    ...(unapproved ? { unapproved } : {}),
    ...(entry.kind === 'tag' ? { examples: examplesOf(pages, entry.slug) } : {}),
    version: version ?? '',
    form: formFromEntry(entry),
    vocabulary,
    uses: pagesNaming(pages).get(storageSlug) ?? 0,
    errors: [],
  };
}

async function vocabularyDeps(c: AppCtx, config: GazetteerConfig): Promise<VocabularyDeps> {
  const options = { origin: config.site.origin, cache: edgeCache() };
  const repo = new D1VocabularyRepository(c.env.DB);
  const { vocabulary, version } = await repo.loadForChange();
  const publish = await createPublishDeps(c.env, config, { ...options, vocabulary });
  return { publish, vocabulary: repo, version };
}

/** After a change: renders the first stale pages, then shows the entry in the overview. */
async function finish(c: AppCtx, config: GazetteerConfig, storageSlug: string) {
  // The vocabulary is read again, as it is after the change.
  await renderQueued((await vocabularyDeps(c, config)).publish);
  const list = storageSlug.startsWith('tags/') ? TAGS_PATH : VOCABULARY_PATH;
  return c.redirect(`${list}#${storageSlug}`, 303);
}

/** False if someone else changed the vocabulary first. Then nothing changed. */
async function succeeds(change: Promise<void>): Promise<boolean> {
  try {
    await change;
    return true;
  } catch (error) {
    if (error instanceof VocabularyConflictError) return false;
    throw error;
  }
}

/** Why a form cannot be used: no session, or a form from another session. */
function formProblem(c: AppCtx, csrf: unknown): Problem | null {
  const session = c.get('session');
  if (!session)
    return {
      status: 401,
      errors: [
        'You’re signed out. Your text is still here. Sign in from another tab or window, then come back. Press the button once to refresh this form, then press it again to save your change.',
      ],
    };
  return csrfMatches(session, csrf)
    ? null
    : {
        status: 403,
        errors: [
          'Your session changed while this page was open. Check your text, then save again.',
        ],
      };
}

function changeBy(c: AppCtx): VocabularyChange {
  return {
    // `formProblem` made sure that there is a session.
    actorId: c.get('session')?.account.id ?? '',
    now: new Date(),
    newId: () => crypto.randomUUID(),
    region: requestRegion(c),
  };
}

function readForm(body: Record<string, unknown>): EntryForm {
  return {
    slug: field(body.slug),
    name: field(body.name),
    plural: field(body.plural),
    group: field(body.group),
    terms: field(body.terms),
    schemaType: field(body.schema_type),
    symbol: field(body.symbol),
  };
}

async function notAllowed(c: AppCtx, config: GazetteerConfig) {
  return page(
    c,
    renderMessage(await appContext(c, config), {
      path: c.req.path,
      ...(isTagPath(c.req.path)
        ? {
            title: 'Only moderators can change this',
            paragraphs: ['Moderators keep the list of tags in order for the whole site.'],
          }
        : {
            title: 'Only admins can change this',
            paragraphs: [
              `${config.labels.areas}, place types and event categories shape the whole site, so only an admin can change them.`,
            ],
          }),
    }),
    403,
  );
}
