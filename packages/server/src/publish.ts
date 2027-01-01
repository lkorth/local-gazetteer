import type {
  AuthorStanding,
  CachePurger,
  GazetteerConfig,
  HtmlStore,
  NewRevision,
  PageFilter,
  PageFrontmatter,
  PageLink,
  PageRecord,
  PageReferences,
  PageRepository,
  PageSummary,
  PublishRenders,
  QueuedTarget,
  RecentChange,
  RenderTarget,
  Review,
  RevisionRecord,
  StoredKey,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  ALL_HTML_TAG,
  HiddenVersionError,
  allTargets,
  RESERVED_SLUGS,
  currentArea,
  currentEventCategories,
  currentPlaceTypes,
  currentTags,
  slugsCountedUnder,
  MAX_EDIT_SUMMARY_LENGTH,
  ProtectedPageError,
  OtherVersionError,
  ReviewRefusedError,
  RevisionConflictError,
  StalePlanError,
  decideRevisionStatus,
  describedEntry,
  descriptionSlug,
  descriptionTitles,
  findArea,
  findGroup,
  findPlaceType,
  fnv1a,
  linkedEntries,
  mainPhotoOf,
  parseEntrySlug,
  parsePageSource,
  pathCacheTag,
  photoFilePaths,
  placeTypesOfGroup,
  placeTypeSlugs,
  planRender,
  renderMarkdown,
  replaceTitle,
  routesFor,
  splitFrontmatter,
  wasPublic,
} from '@local-gazetteer/core';
import type { AssetManifest, PageView, VocabularyContext } from '@local-gazetteer/render';
import {
  renderArea,
  renderAreaIndex,
  renderGroup,
  renderEventCategory,
  renderEventCategoryIndex,
  renderHome,
  renderMapPlaces,
  renderOffline,
  renderPage,
  renderPhotoPage,
  renderPlaceType,
  renderPlaceTypeIndex,
  renderRecent,
  renderRemovedPhoto,
  renderTag,
  renderTagIndex,
} from '@local-gazetteer/render';
import type { D1PhotoRepository } from './photo-repository.js';
import { photoLookup } from './photos-in-text.js';
import type { D1AnswerRepository } from './answer-repository.js';
import type { D1QuestionRepository } from './question-repository.js';
import type { SeenEdit } from './combined-edits.js';
import { combineWithPage } from './combined-edits.js';
import { loadPublished } from './revision-text.js';
import type { D1RenderQueue, TakenTarget } from './render-queue.js';
import { TAGS_PER_REQUEST } from './purge.js';
import { StorageDownError } from './r2-html-store.js';
import { FIRST_RETRY_MS, withFreshPlan } from './render-queue.js';

/** Number of entries on the home page and the recent changes page. */
const HOME_RECENT_LIMIT = 10;
const RECENT_LIMIT = 100;
/** Open questions on a page itself. The others are on the list of questions. */
const QUESTIONS_ON_PAGE = 3;

export interface PublishDeps {
  config: GazetteerConfig;
  assets: AssetManifest;
  /** The active vocabulary, read from D1 once per request. */
  vocabulary: Vocabulary;
  /**
   * Reads the vocabulary again. A publish renders with this one, because an entry can change
   * after the request read `vocabulary`. Without it, a publish renders with `vocabulary`.
   */
  loadVocabulary?: () => Promise<Vocabulary>;
  repo: PageRepository;
  photos: D1PhotoRepository;
  questions: D1QuestionRepository;
  answers: D1AnswerRepository;
  html: HtmlStore;
  /** The pages that wait for a render. */
  queue: D1RenderQueue;
  purger: CachePurger;
  now: () => Date;
  newId: () => string;
  /** Called when a purge fails. The edit still succeeds. */
  onPurgeError?: (error: unknown) => void;
  /**
   * Runs work after the answer is sent. A publish renders pages that waited for a retry this
   * way. Without it, the publish waits for them.
   */
  waitUntil?: (promise: Promise<unknown>) => void;
}

/**
 * Dependencies whose vocabulary is at least as new as `version`, the site version that every
 * page rendered with them is stored under.
 */
export interface RenderDeps extends PublishDeps {
  version: number;
}

/**
 * Reads the site version, and then the vocabulary. The order matters: a page can hold newer
 * data than its version says, which a later render puts right, but never older data.
 */
async function currentState(deps: PublishDeps): Promise<RenderDeps> {
  const version = await deps.repo.siteVersion();
  return { ...deps, version, vocabulary: await latestVocabulary(deps) };
}

export const latestVocabulary = async (deps: PublishDeps): Promise<Vocabulary> =>
  (await deps.loadVocabulary?.()) ?? deps.vocabulary;

export interface RevisionInput {
  slug: string;
  source: string;
  summary: string;
  author: { id: string } & AuthorStanding;
  /**
   * The revision the editor started from, or null for a new page. If the page changed
   * since then, the edit is refused as a conflict instead of silently overwriting it.
   * Leave it out only for imports and seed data, which edit the latest revision.
   */
  baseRevisionId?: string | null;
  /**
   * The author's own edit that waited when the editor opened, or null if there was none. If the
   * author sent another one since, an edit that has to wait is refused, because it would replace
   * that one unseen. Leave it out where no form shows the author what waits.
   */
  waitingRevisionId?: string | null;
  /**
   * The questions that this edit answers (decision 0027). They close when the edit goes live. One
   * that is not open anymore then changes nothing, and never stops the edit.
   */
  questionIds?: readonly string[];
  /**
   * The id of the old version that this edit restores. The edit is refused if a moderator hid that one
   * (decision 0031), also during the publish.
   */
  restores?: string;
  /** Override the timestamp, for imports and seed data. */
  createdAt?: string;
}

export interface RevisionOptions {
  /**
   * Render and purge the affected pages. Defaults to true. With `later`, the pages only go to
   * the queue. Bulk imports and the seed pass false, store every revision, and then call
   * `rebuildAll` once.
   */
  render?: boolean | 'later';
}

/** Targets rendered at the same time. Keeps D1 and R2 busy without flooding them. */
const RENDER_CONCURRENCY = 6;

/**
 * Pages rendered in one request. Each page costs several calls to D1 and R2, and Workers
 * limit the calls and the CPU time of a request. The rest waits in the queue.
 */
export const RENDERS_PER_REQUEST = 100;

/**
 * Pages of the queue that a publish renders after its own. Work after the answer may take
 * 30 seconds at most.
 */
const RENDERS_AFTER_PUBLISH = 20;

/** Pages of the queue that one scheduled run renders. It may take longer than a request. */
export const RENDERS_PER_SCHEDULED_RUN = 500;

export type RevisionResult =
  | {
      ok: true;
      status: 'published';
      revisionId: string;
      /** Storage keys of the pages that show the edit now. */
      rendered: string[];
      /**
       * Storage keys of the pages that could not be updated yet. They are in the queue, and a
       * later publish or the scheduled job renders them.
       */
      waiting: string[];
    }
  | {
      ok: true;
      status: 'pending';
      revisionId: string;
      /** True if the page is protected, so that only a moderator or an admin can approve it. */
      needsModerator: boolean;
    }
  | RevisionFailure;

interface RevisionFailure {
  ok: false;
  errors: string[];
  /** Someone else changed the page first. */
  conflict?: true;
  /** The reviewer may not decide about this edit. */
  refused?: true;
  /** The author sent another version, which waits for review. */
  otherVersion?: true;
}

export const CANNOT_RESTORE_HIDDEN = 'A moderator hid this version, so nobody can restore it.';

/**
 * The write path: validate, store the revision, and if it is published,
 * render every static output it affects and purge those from the cache.
 */
export async function submitRevision(
  deps: PublishDeps,
  input: RevisionInput,
  options: RevisionOptions = {},
): Promise<RevisionResult> {
  const render = options.render ?? true;
  const routes = routesFor(deps.config);
  if (!routes.isValidStorageSlug(input.slug))
    return { ok: false, errors: [`"${input.slug}" can’t be used as a page name`] };

  const parsed = parsePageSource(input.source, deps.config, deps.vocabulary);
  if (!parsed.ok) return parsed;
  const slugErrors = routes.checkPage(input.slug, parsed.value.frontmatter, deps.vocabulary);
  if (slugErrors.length) return { ok: false, errors: slugErrors };

  const needsApproval = await deps.repo.needsApproval(input.slug);
  const status = decideRevisionStatus(input.author, deps.config.moderation, { needsApproval });
  if (status === 'refused') return { ok: false, errors: ['This account can’t edit'] };

  const summary = input.summary.trim();
  if (summary.length > MAX_EDIT_SUMMARY_LENGTH)
    return {
      ok: false,
      errors: [
        `The description of your change must be ${MAX_EDIT_SUMMARY_LENGTH} characters or fewer`,
      ],
    };

  const existing = await deps.repo.getPage(input.slug);
  const current = existing?.currentRevisionId ?? null;
  if (input.baseRevisionId !== undefined && input.baseRevisionId !== current)
    return changedPage(routes, await latestVocabulary(deps), input.slug, parsed.value.frontmatter);
  if (existing) {
    const currentRevision = await deps.repo.getRevision(existing.currentRevisionId);
    // A hidden one isn't the current version anymore, so the publish below is a conflict.
    if (!currentRevision?.hidden && currentRevision?.source === input.source)
      return { ok: false, errors: ['This edit changes nothing on the page'] };
  }

  const questionIds = await deps.questions.openIdsOnPage(input.slug, input.questionIds ?? []);
  const createdAt = input.createdAt ?? deps.now().toISOString();
  const revisionId = deps.newId();
  const revision: NewRevision = {
    id: revisionId,
    slug: input.slug,
    parentRevisionId: current,
    authorId: input.author.id,
    source: input.source,
    summary,
    status,
    createdAt,
    ...(questionIds.length ? { questionIds } : {}),
    restores: input.restores,
  };
  const isHidden = (error: unknown): RevisionFailure | null =>
    error instanceof HiddenVersionError
      ? { ok: false, conflict: true, errors: [CANNOT_RESTORE_HIDDEN] }
      : null;
  const hold = async (needsModerator: boolean): Promise<RevisionResult> => {
    try {
      await deps.repo.insertRevision({ ...revision, status: 'pending' }, input.waitingRevisionId);
    } catch (error) {
      const hidden = isHidden(error);
      if (hidden) return hidden;
      if (!(error instanceof OtherVersionError)) throw error;
      return { ok: false, otherVersion: true, errors: ['You already sent another version'] };
    }
    return { ok: true, status: 'pending', revisionId, needsModerator };
  };
  if (status === 'pending') return hold(needsApproval);

  try {
    return await publishParsed(deps, {
      revision,
      frontmatter: parsed.value.frontmatter,
      body: parsed.value.body,
      existing,
      publishedAt: createdAt,
      render,
      store: (page, references, renders) =>
        deps.repo.publishRevision(revision, page, references, renders),
    });
  } catch (error) {
    const hidden = isHidden(error);
    if (hidden) return hidden;
    // Someone protected the page after the look above, or the author is no longer a moderator.
    if (!(error instanceof ProtectedPageError)) throw error;
    // Nobody could approve an edit of an old version, so that is a conflict here too. The unique
    // index misses a page that someone else created, or that changed after the transaction.
    const latest = await deps.repo.getPage(input.slug);
    if ((latest?.currentRevisionId ?? null) !== current)
      return changedPage(
        routes,
        await latestVocabulary(deps),
        input.slug,
        parsed.value.frontmatter,
      );
    return hold(true);
  }
}

export interface Reviewer {
  id: string;
  /** Where the request came from, for the audit log. */
  region?: string | null;
}

/**
 * Publishes an edit that waited for review, as if its author had published it now.
 * It is refused if the page changed after the author started: approving it would undo
 * the newer edit (`approveCombinedEdit` keeps both). It is also refused if this reviewer may not decide about edits of the page.
 * Rejecting needs no rendering, so `rejectRevision` in the repository does that alone.
 */
export async function approveRevision(
  deps: PublishDeps,
  revisionId: string,
  reviewer: Reviewer,
): Promise<RevisionResult> {
  const revision = await deps.repo.getRevision(revisionId);
  if (revision?.status !== 'pending' || revision.hidden) return NOT_WAITING;
  const routes = routesFor(deps.config);
  const parsed = parsePageSource(revision.source, deps.config, deps.vocabulary);
  if (!parsed.ok) return parsed;
  const slugErrors = routes.checkPage(revision.slug, parsed.value.frontmatter, deps.vocabulary);
  if (slugErrors.length) return { ok: false, errors: slugErrors };

  const existing = await deps.repo.getPage(revision.slug);
  if ((existing?.currentRevisionId ?? null) !== revision.parentRevisionId)
    return reviewResult(
      revision.slug,
      changedPage(routes, await latestVocabulary(deps), revision.slug, parsed.value.frontmatter),
    );
  const review = reviewBy(deps, reviewer);
  return reviewResult(
    revision.slug,
    await publishReviewed(deps, revision, review, parsed.value, existing),
  );
}

export const CHANGED_DURING_REVIEW =
  'The page changed again while you were reviewing this edit, so nothing was approved. The review queue shows what the edit changes now.';

/**
 * Publishes an edit whose page changed after it was sent, together with those changes (decision 0035). The
 * result is a new version by the author of the edit, which names the edit. It's refused unless the
 * result is exactly what the reviewer saw.
 */
export async function approveCombinedEdit(
  deps: PublishDeps,
  revisionId: string,
  reviewer: Reviewer,
  seen: SeenEdit,
): Promise<RevisionResult> {
  const edit = await deps.repo.getRevision(revisionId);
  if (edit?.status !== 'pending' || edit.hidden) return NOT_WAITING;
  const moved: RevisionFailure = { ok: false, conflict: true, errors: [CHANGED_DURING_REVIEW] };
  const [current, base, vocabulary] = await Promise.all([
    loadPublished(deps.repo, edit.slug),
    edit.parentRevisionId ? deps.repo.getRevision(edit.parentRevisionId) : null,
    latestVocabulary(deps),
  ]);
  if (current?.page.currentRevisionId !== seen.currentRevisionId) return moved;
  const combined = await combineWithPage(deps.config, vocabulary, base, current, edit);
  if (combined.kind !== 'ready' || combined.seen.hash !== seen.hash) return moved;
  const parsed = parsePageSource(combined.source, deps.config, vocabulary);
  if (!parsed.ok) return parsed;
  const review = reviewBy(deps, reviewer);
  const revision: RevisionRecord = {
    id: deps.newId(),
    slug: edit.slug,
    parentRevisionId: current.page.currentRevisionId,
    authorId: edit.authorId,
    source: combined.source,
    summary: edit.summary,
    status: 'pending',
    createdAt: review.at,
    ...(edit.questionIds && { questionIds: edit.questionIds }),
    combines: edit.id,
  };
  const result = await publishReviewed(deps, revision, review, parsed.value, current.page);
  return !result.ok && result.conflict ? moved : result;
}

const NOT_WAITING: RevisionFailure = { ok: false, errors: ['This edit isn’t waiting for review'] };

const reviewBy = (deps: PublishDeps, reviewer: Reviewer): Review => ({
  id: deps.newId(),
  reviewerId: reviewer.id,
  region: reviewer.region ?? null,
  at: deps.now().toISOString(),
});

async function publishReviewed(
  deps: PublishDeps,
  revision: RevisionRecord,
  review: Review,
  { frontmatter, body }: { frontmatter: PageFrontmatter; body: string },
  existing: PageRecord | null,
): Promise<RevisionResult> {
  try {
    return await publishParsed(deps, {
      revision,
      frontmatter,
      body,
      existing,
      publishedAt: review.at,
      render: true,
      store: (page, references, renders) =>
        deps.repo.publishPendingRevision(revision, review, page, references, renders),
    });
  } catch (error) {
    if (!(error instanceof ReviewRefusedError)) throw error;
    return { ok: false, refused: true, errors: ['This account can’t approve this edit'] };
  }
}

/** A reviewer cannot change the edit and try again, so a conflict has a message of its own. */
function reviewResult(slug: string, result: RevisionResult): RevisionResult {
  if (result.ok || !result.conflict) return result;
  return {
    ...result,
    errors: [
      `"${slug}" changed after this edit was made, so approving it would undo the newer edit`,
    ],
  };
}

interface PublishInput {
  revision: RevisionRecord;
  frontmatter: PageFrontmatter;
  body: string;
  existing: PageRecord | null;
  /** When the revision goes live. */
  publishedAt: string;
  render: boolean | 'later';
  /**
   * Stores the revision and the page, and queues the renders, in one transaction. Returns the
   * site version that the transaction left.
   */
  store: (
    page: PageRecord,
    references: PageReferences,
    renders?: PublishRenders,
  ) => Promise<number>;
}

/**
 * Stores a published revision, then renders and purges the pages it affects. After the
 * transaction the edit is live, so nothing that fails from there on is an error: the pages
 * are in the queue, and `waiting` names them.
 */
async function publishParsed(deps: PublishDeps, input: PublishInput): Promise<RevisionResult> {
  const { revision, frontmatter, existing } = input;
  const slug = revision.slug;
  const routes = routesFor(deps.config);
  const linksBefore = input.render && existing ? await deps.repo.linksOf(slug) : [];
  const page: PageRecord = {
    ...frontmatter,
    slug,
    currentRevisionId: revision.id,
    createdAt: existing?.createdAt ?? input.publishedAt,
    updatedAt: input.publishedAt,
  };

  // The pages to render follow from the vocabulary, from the links to this page and from the state
  // of its photos. If one of them changes before the transaction, the transaction fails, and this
  // starts again.
  const store = async () => {
    const state = input.render ? await currentState(deps) : { ...deps, version: 0 };
    // The entry of a description page can have another name by now, or be retired.
    const errors = routes.checkPage(slug, frontmatter, state.vocabulary);
    if (errors.length) {
      // If the page has its new title already, only a reload helps the author.
      const latest = await deps.repo.getPage(slug);
      const changed = (latest?.currentRevisionId ?? null) !== revision.parentRevisionId;
      return changed
        ? changedPage(routes, state.vocabulary, slug, frontmatter)
        : { ok: false as const, errors };
    }
    const { links, photos } = renderMarkdown(input.body, {
      siteOrigin: deps.config.site.origin,
      entry: linkedEntries(routes, state.vocabulary),
    });
    const named = new Set(frontmatter.mainPhoto ? [frontmatter.mainPhoto, ...photos] : photos);
    const references = {
      links: links.filter((s) => s !== slug),
      photos: [...named],
      mainPhoto: frontmatter.mainPhoto,
    };
    if (!input.render) {
      await input.store(page, references);
      return { state, targets: [], later: [] };
    }
    const [photosBefore, photosAfter] = await Promise.all([
      existing ? deps.photos.publicIdsInPage(slug) : [],
      deps.photos.publicIdsOf(references.photos),
    ]);
    const planned = planRender(routes, state.vocabulary, {
      slug,
      before: existing,
      after: frontmatter,
      linksBefore,
      linksAfter: links,
      // Only a new page changes the pages that link to it.
      linkedFrom: existing ? [] : await deps.repo.linkedFrom(slug),
      photosBefore,
      photosAfter,
    }).map((target): QueuedTarget => ({ key: routes.targetKey(target), target }));
    const own = input.render === 'later' ? 0 : RENDERS_PER_REQUEST;
    const [targets, later] = [planned.slice(0, own), planned.slice(own)];
    const heldUntil = deps.now().getTime() + FIRST_RETRY_MS;
    const renders = { plannedAt: state.version, targets, heldUntil, later };
    // Nobody changed anything since the state was read, so it also fits the new version.
    const version = await input.store(page, references, renders);
    return { state: { ...state, version }, targets, later };
  };
  let stored: Awaited<ReturnType<typeof store>>;
  try {
    stored = await withFreshPlan(store);
  } catch (error) {
    if (error instanceof RevisionConflictError) return conflict(slug);
    if (error instanceof StalePlanError)
      return { ok: false, errors: ['The site is very busy right now. Try again in a moment.'] };
    throw error;
  }
  if ('ok' in stored) return stored;

  const { state, targets, later } = stored;
  const { rendered, waiting } = await renderAndSettle(state, targets);
  // If storage or the purge has a problem, a retry right away only meets it again.
  if (input.render === true && !waiting.length)
    await inBackground(deps, renderQueued(deps, { limit: RENDERS_AFTER_PUBLISH }));
  return {
    ok: true,
    status: 'published',
    revisionId: revision.id,
    rendered,
    waiting: [...waiting, ...later.map((t) => t.key)],
  };
}

async function inBackground(deps: PublishDeps, work: Promise<unknown>): Promise<void> {
  const logged = work.catch((error: unknown) => console.error('renderQueued failed', error));
  if (deps.waitUntil) deps.waitUntil(logged);
  else await logged;
}

/** Pages that a request took from the queue and rendered. They stay in it until `settleParts`. */
export interface RenderedPart {
  state: RenderDeps;
  isRebuild: boolean;
  targets: readonly QueuedTarget[];
  /** What became of each target. */
  results: readonly TargetResult[];
  tags: string[];
  /** True if storage counts as down. A failed write of a rebuild then doesn't count as an attempt. */
  isDown: boolean;
}

async function renderPart(
  state: RenderDeps,
  targets: readonly (QueuedTarget & Partial<TakenTarget>)[],
  isRebuild = false,
): Promise<RenderedPart> {
  const results = await renderTargets(
    state,
    targets.map((t) => t.target),
    { isRebuild },
  );
  return {
    state,
    isRebuild,
    targets,
    results,
    tags: isRebuild
      ? await rebuildTags(state, targets, results)
      : results.flatMap((result) => result.tags),
    isDown: results.some((result) => result.error instanceof StorageDownError),
  };
}

/**
 * What to purge after a part of a rebuild. One tag covers all its pages, because it has too many for
 * the limits on purges. The path tags are for the Cache API of this data center. They leave out the
 * files of public photos, which a rebuild doesn't change.
 */
async function rebuildTags(
  { photos }: RenderDeps,
  targets: readonly (QueuedTarget & Partial<TakenTarget>)[],
  results: readonly TargetResult[],
): Promise<string[]> {
  // An earlier attempt can have removed a page and then failed to purge it.
  const isChanged = (result: TargetResult, i: number) =>
    !result.error && (result.stored || result.removed || (targets[i]?.attempts ?? 1) > 1);
  if (!results.some(isChanged)) return [];
  const ids = targets.flatMap(({ target }) => (target.kind === 'photo' ? [target.id] : []));
  const shown = new Set(await photos.publicIdsOf(ids));
  return [
    ALL_HTML_TAG,
    ...targets.flatMap(({ key, target }) => [
      pathCacheTag(pathOfKey(key)),
      ...(target.kind === 'photo' && !shown.has(target.id) ? photoFileTags(target.id) : []),
    ]),
  ];
}

/**
 * Purges rendered pages, and takes the finished ones off the queue. A page whose purge failed
 * counts as unfinished: the edge can still hold the old copy. With `onePurge`, more tags than fit in
 * one request become the tag of all pages. Returns the storage keys of each part.
 */
export async function settleParts(
  deps: PublishDeps,
  parts: readonly RenderedPart[],
  { onePurge = false } = {},
): Promise<{ rendered: string[]; waiting: string[] }[]> {
  const tags = new Set(parts.flatMap((part) => part.tags));
  if (onePurge && tags.size > TAGS_PER_REQUEST) tags.add(ALL_HTML_TAG);
  const purged = await purge(deps, [...tags]);
  return Promise.all(
    parts.map(async ({ state, isRebuild, targets, results, isDown }) => {
      // After a restore of the database, no render with this version counts (`acceptNewer`).
      const restored = results.some((r) => r.error instanceof RestoredDatabaseError);
      const isDone = (r: TargetResult) => purged && !restored && !r.error;
      const isSkipped = (r: TargetResult) =>
        r.error instanceof StorageDownError || (isRebuild && isDown && r.isStorageError === true);
      // The key in the queue, and not that of the result: it is another one if the area path changed.
      const keys = (which: (r: TargetResult) => boolean) =>
        targets.flatMap(({ key }, i) => (results[i] && which(results[i]) ? [key] : []));
      // If this fails, the pages stay in the queue and are rendered once more, which is harmless.
      await state.queue
        .settle(
          state.version,
          keys(isDone),
          keys((r) => !isDone(r) && !isSkipped(r)),
          keys((r) => !isDone(r) && isSkipped(r)),
        )
        .catch(logQueueError);
      return {
        rendered: restored ? [] : keys((r) => r.stored),
        waiting: keys((r) => !isDone(r)),
      };
    }),
  );
}

/** Renders and purges pages that are in the queue, for the request whose change queued them. */
async function renderAndSettle(
  state: RenderDeps,
  targets: readonly QueuedTarget[],
): Promise<{ rendered: string[]; waiting: string[] }> {
  if (targets.length === 0) return { rendered: [], waiting: [] };
  const [outcome] = await settleParts(state, [await renderPart(state, targets)]);
  return outcome ?? { rendered: [], waiting: [] };
}

/**
 * Takes the next pages of the queue and renders them, and returns null if there are none. If
 * nothing could be rendered at all, it logs why and gives the pages back.
 */
export async function takePart(
  deps: PublishDeps,
  limit: number,
  { early = false, rebuild = false } = {},
): Promise<RenderedPart | null> {
  const { version, targets } = await deps.queue.take(limit, deps.now(), { early, rebuild });
  if (!targets.length) return null;
  try {
    // Read after the version, like all data of a render.
    const vocabulary = await latestVocabulary(deps);
    return await renderPart({ ...deps, version, vocabulary }, targets, rebuild);
  } catch (error) {
    console.error('rendering the queue failed', error);
    const keys = targets.map((t) => t.key);
    // For a rebuild, this is no attempt: it would end without the pages.
    await deps.queue
      .settle(version, [], rebuild ? [] : keys, rebuild ? keys : [])
      .catch(logQueueError);
    return null;
  }
}

/**
 * True if storage takes a write now. A few failed writes can come from the pages themselves, so this
 * writes one that has no data.
 */
export async function storageWorks(deps: PublishDeps): Promise<boolean> {
  const [result] = await renderTargets(await currentState(deps), [{ kind: 'offline' }]);
  return !result?.error;
}

/**
 * Renders pages that a change without a revision queued and holds (`addStatement`). `version` is
 * the site version that the change left. The change is stored by now, so nothing that fails here is
 * an error. Returns the storage keys of the pages that still wait in the queue.
 */
export async function renderHeld(
  deps: PublishDeps,
  version: number,
  targets: readonly QueuedTarget[],
): Promise<string[]> {
  try {
    const vocabulary = await latestVocabulary(deps);
    return (await renderAndSettle({ ...deps, version, vocabulary }, targets)).waiting;
  } catch (error) {
    console.error('rendering after a change failed', error);
    const keys = targets.map((t) => t.key);
    await deps.queue.settle(version, [], keys).catch(logQueueError);
    return keys;
  }
}

const logQueueError = (error: unknown) => console.error('updating the render queue failed', error);

/**
 * Renders the first pages of the queue, and returns how many still wait. Before that,
 * description pages get the current names of their entries, also if nothing waits: the
 * request that renamed an entry can have failed after that. A failure is logged, and its
 * pages stay in the queue. `early` also takes pages that failed before and whose next
 * attempt is not due yet.
 */
export async function renderQueued(
  deps: PublishDeps,
  { limit = RENDERS_PER_REQUEST, early = false }: { limit?: number; early?: boolean } = {},
): Promise<number> {
  await correctTitles(deps);
  const part = await takePart(deps, limit, { early });
  if (part) await settleParts(deps, [part]);
  return deps.queue.count(deps.now());
}

/** Gives description pages the names of their entries, and logs what fails. */
export async function correctTitles(deps: PublishDeps): Promise<void> {
  try {
    const { skipped } = await syncDescriptionTitles(deps);
    for (const { slug, reason } of skipped)
      console.warn(`renderQueued: the page "${slug}" keeps its old title: ${reason}`);
  } catch (error) {
    console.error('updating the titles of description pages failed', error);
  }
}

/**
 * The answer when someone else changed the page first. It is a conflict, which the author can
 * solve, unless the page describes an entry that is no longer in use. Nobody can save that one.
 */
function changedPage(
  routes: ReturnType<typeof routesFor>,
  vocabulary: Vocabulary,
  slug: string,
  frontmatter: PageFrontmatter,
): RevisionFailure {
  if (parseEntrySlug(slug) === null || describedEntry(vocabulary, slug)) return conflict(slug);
  return { ok: false, errors: routes.checkPage(slug, frontmatter, vocabulary) };
}

function conflict(slug: string): RevisionFailure {
  return {
    ok: false,
    conflict: true,
    errors: [`Someone else changed "${slug}" while you were editing. Reload it and try again.`],
  };
}

/**
 * Renders every static output from the database, deletes stored pages that no longer have
 * a source (a tag nobody uses, an empty listing, the old area path), and purges every
 * cached page. Use after a theme change, a configuration change or a restore.
 *
 * Before it renders, it gives description pages the names of their entries (see
 * `syncDescriptionTitles`). It refuses to start, and changes nothing, if a page has a slug
 * that the engine or the area path now reserves: readers cannot reach that page.
 *
 * Publishes can run at the same time. The rebuild raises the site version first, above the
 * version of every stored page. So it replaces every page from before it, also after the
 * database went back to an earlier state, and never one from a publish that came later. If a
 * page fails, the others are still rendered, the failed ones go to the queue, and the error
 * is thrown. If the purge fails, every page goes to the queue, and none leaves it.
 */
export async function rebuildAll(deps: PublishDeps): Promise<string[]> {
  const blocked = await unreachablePages(deps);
  if (blocked.length) {
    throw new Error(
      `These pages use a slug that the engine or the area path reserves: ${blocked.join(', ')}. ` +
        'If it is the area path, choose another areaPath in the configuration.',
    );
  }
  const sync = await syncDescriptionTitles(deps);
  for (const { slug, reason } of sync.skipped)
    console.warn(`rebuildAll: the page "${slug}" keeps its old title: ${reason}`);
  for (let after: string | null = ''; after !== null;)
    after = (await deps.repo.rebuildSearchIndex?.(after)) ?? null;

  const { state, targets } = await planRebuild(deps);
  const results = await renderTargets(state, targets, { isRebuild: true });
  const failed = new Set(results.filter((r) => r.error).map((r) => r.key));
  const { listed, stale } = await findWithoutSource(state, failed);
  const { removed, notRemoved } = await removeStored(state, stale);
  // One tag covers every page for the global purge. The per-path tags let a purger that
  // cannot purge by tag (the local Cache API) still remove each page. Pages that were removed
  // before are among them, because the purge of that removal can have failed.
  const purged = await purge(deps, [
    ALL_HTML_TAG,
    ...results.flatMap((r) => r.tags),
    ...listed.flatMap((o) => tagsOfKey(deps, o.key)),
  ]);

  const notRendered = results.flatMap((r, i) => {
    const target = targets[i];
    return target && (r.error || !purged) ? [{ key: r.key, target }] : [];
  });
  const toRemove = purged
    ? notRemoved.map((r) => r.key)
    : [...removed, ...notRemoved.map((r) => r.key)];
  const unfinished = [...notRendered, ...removalTargets(deps, toRemove)];
  // Without the purge, the edge can still have pages that an earlier request removed.
  if (purged) await deps.queue.settleRebuild(state.version, unfinished, toRemove);
  else await deps.queue.add(unfinished);

  const errors: unknown[] = [
    ...results.flatMap((r) => (r.error ? [r.error] : [])),
    ...notRemoved.map((r) => r.reason),
    ...(purged ? [] : [new Error('the cache purge failed, so readers can still get old pages')]),
  ];
  if (errors.length)
    throw new AggregateError(
      errors,
      `rebuildAll could not update every page: ${String(errors[0])}`,
    );
  return results.filter((r) => r.stored).map((r) => r.key);
}

// The parts of a rebuild. `rebuildAll` runs them in one call, and `continueRebuild` in
// site-rebuild.ts over several requests.

/** Pages with a slug that the engine or the area path reserves now, so readers cannot reach them. */
export async function unreachablePages({ config, repo }: PublishDeps): Promise<string[]> {
  const { areaPath } = routesFor(config);
  const reserved = new Set([...RESERVED_SLUGS, areaPath, ...(config.formerAreaPaths ?? [])]);
  return [...(await repo.existingSlugs([...reserved]))].sort();
}

/**
 * Raises the site version above the version of every stored page, and then works out every page of
 * the site. A page that is missing from the targets is newer than the version in `state`, so
 * nothing that uses this version can remove it as one without a source.
 */
export async function planRebuild(
  deps: PublishDeps,
): Promise<{ state: RenderDeps; targets: RenderTarget[] }> {
  const highest = (await deps.html.list('html/')).reduce((n, o) => Math.max(n, o.version), 0);
  const version = await deps.repo.raiseSiteVersion(highest);
  const vocabulary = await latestVocabulary(deps);
  const state: RenderDeps = { ...deps, version, vocabulary, repo: shareListings(deps.repo) };
  const [pages, photoIds] = await Promise.all([state.repo.listPages(), deps.photos.publicIds()]);
  return { state, targets: allTargets(routesFor(deps.config), vocabulary, pages, photoIds) };
}

/**
 * The stored pages without a source, for a rebuild that has rendered every target. A page that it
 * rendered has at least its version, so the older ones have no source any more, except those in
 * `keep`: the pages that are still to be rendered. `listed` is everything that is stored, with the
 * marks of removed pages.
 */
export async function findWithoutSource(
  { html, version }: Pick<RenderDeps, 'html' | 'version'>,
  keep: ReadonlySet<string>,
): Promise<{ listed: StoredKey[]; stale: string[] }> {
  const listed = await html.list('html/');
  const isStale = (o: StoredKey) => !o.removed && o.version < version && !keep.has(o.key);
  return { listed, stale: listed.filter(isStale).map((o) => o.key) };
}

/** Removes stored pages, a few at once, so that storage that is down gets few calls. */
export async function removeStored(
  { html, version }: Pick<RenderDeps, 'html' | 'version'>,
  keys: readonly string[],
): Promise<{ removed: string[]; notRemoved: { key: string; reason: unknown }[] }> {
  const removed: string[] = [];
  const notRemoved: { key: string; reason: unknown }[] = [];
  await inParallel(keys, async (key) => {
    try {
      await html.remove(key, version);
      removed.push(key);
    } catch (reason) {
      notRemoved.push({ key, reason });
    }
  });
  return { removed, notRemoved };
}

/** The path tags of a stored page, and for the page of a photo also those of its files. */
export function tagsOfKey({ config }: PublishDeps, key: string): string[] {
  const path = pathOfKey(key);
  const target = routesFor(config).targetFromPath(path);
  return [pathCacheTag(path), ...(target?.kind === 'photo' ? photoFileTags(target.id) : [])];
}

/**
 * What to queue so that a later request removes these pages. A page under a former area path has no
 * target any more. Only the next rebuild removes it.
 */
export function removalTargets(deps: PublishDeps, keys: readonly string[]): QueuedTarget[] {
  const routes = routesFor(deps.config);
  return keys.flatMap((key) => {
    const target = routes.targetFromPath(pathOfKey(key));
    return target && routes.targetKey(target) === key ? [{ key, target }] : [];
  });
}

/** The account that owns pages the engine creates itself. Migration 0001 creates it. */
const SYSTEM_AUTHOR = {
  id: 'system',
  trustLevel: 'admin',
  publishedEditCount: 0,
  status: 'active',
} as const;

export interface TitleSyncResult {
  /** Description pages that got their entry's name as their title. */
  renamed: string[];
  /** Pages that still have another title, and why. The next `renderQueued` tries again. */
  skipped: { slug: string; reason: string }[];
}

/**
 * Gives every description page the name of its entry as its title. Only the admin pages
 * rename an entry, and `submitRevision` refuses any other title for a description page.
 * The system account makes the edits. Each one queues the pages that show the title, in its
 * own transaction. Nothing is rendered here.
 */
export async function syncDescriptionTitles(deps: PublishDeps): Promise<TitleSyncResult> {
  const vocabulary = await latestVocabulary(deps);
  const names = descriptionTitles(vocabulary);
  const renamed: string[] = [];
  const skipped: TitleSyncResult['skipped'] = [];
  for (const slug of await deps.repo.otherTitles(names)) {
    const name = names.get(slug) ?? '';
    const published = await loadPublished(deps.repo, slug);
    const source = published?.source ? replaceTitle(published.source, name) : null;
    if (!published || source === null) {
      skipped.push({ slug, reason: 'its source has no readable frontmatter' });
      continue;
    }
    const outcome = await submitRevision(
      { ...deps, vocabulary },
      {
        slug,
        source,
        summary: `Renamed to "${name}"`,
        author: SYSTEM_AUTHOR,
        // If someone else changes the page first, keep their edit. The next call tries again.
        baseRevisionId: published.page.currentRevisionId,
      },
      { render: 'later' },
    );
    if (outcome.ok) renamed.push(slug);
    else if (outcome.conflict) skipped.push({ slug, reason: 'someone else changed it first' });
    else skipped.push({ slug, reason: outcome.errors.join('; ') });
  }
  if (skipped.length === 0) return { renamed, skipped };
  // Another request can have given a page the right name in the meantime.
  const latest = descriptionTitles(await latestVocabulary(deps));
  const wrong = new Set(await deps.repo.otherTitles(latest));
  return { renamed, skipped: skipped.filter(({ slug }) => wrong.has(slug)) };
}

/** `html/elm-park.html` → `/elm-park`. */
export function pathOfKey(key: string): string {
  const path = key.slice('html'.length, -'.html'.length);
  return path === '/index' ? '/' : path;
}

/** What became of one target. */
interface TargetResult {
  key: string;
  /** Tags to purge. */
  tags: string[];
  /** True if the target has a page now: this render, or that of a later publish. */
  stored: boolean;
  /** True if this render removed the stored page, because the target has nothing to show. */
  removed?: boolean;
  error?: Error;
  /** True if the error came from storage. */
  isStorageError?: boolean;
}

/** Wraps an error of storage, to tell it from one of the page itself. */
class StorageError extends Error {}

const fromStorage = <T>(work: Promise<T>): Promise<T> =>
  work.catch((cause: unknown) => {
    throw new StorageError('storage failed', { cause });
  });

/** Runs `work` for every item, a few at the same time. */
async function inParallel<T>(
  items: readonly T[],
  work: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      await work(items[index] as T, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(RENDER_CONCURRENCY, items.length) }, worker));
}

/**
 * Renders and stores `targets`, and returns what became of each one, in their order. The
 * listing of a retired entry with a replacement is stored as a redirect. A target with
 * nothing to show, such as a listing that became empty, loses its stored page. If a target
 * fails, the error is logged and the others still render. A rebuild asks for every listing, so with
 * `isRebuild`, one that is empty gets no mark if nothing is stored for it.
 */
async function renderTargets(
  deps: RenderDeps,
  targets: readonly RenderTarget[],
  { isRebuild = false } = {},
): Promise<TargetResult[]> {
  const routes = routesFor(deps.config);
  // Listings on the home page, the indexes and every listing page read the same page list.
  // Read it once per publish instead of once per target.
  const shared: RenderDeps = { ...deps, repo: shareListings(deps.repo) };
  const update = async (target: RenderTarget, key: string): Promise<TargetResult> => {
    const { version } = deps;
    const cacheTags = routes.targetCacheTags(target);
    const tags = cacheTags.filter((t) => t !== ALL_HTML_TAG);
    const redirect = routes.replacementPath(target, deps.vocabulary);
    const html = redirect === null ? await renderTarget(shared, target) : '';
    if (html === null) {
      // Pages are never deleted, so a page that does not exist, such as the target of a red
      // link, needs no mark. It is only stored if a restore of the database lost it.
      // The purge runs anyway, because an earlier one can have failed after the removal.
      if ((isRebuild || target.kind === 'page') && !(await fromStorage(deps.html.get(key))))
        return { key, tags, stored: false };
      await acceptNewer(deps, await fromStorage(deps.html.remove(key, version)));
      return { key, tags, stored: false, removed: true };
    }
    const newest = await fromStorage(
      deps.html.put(key, {
        html,
        etag: fnv1a(redirect ?? html),
        cacheTags,
        version,
        ...(redirect === null ? {} : { redirect }),
        ...(target.kind === 'map-places' ? { contentType: 'application/geo+json' } : {}),
      }),
    );
    await acceptNewer(deps, newest);
    return { key, tags, stored: true };
  };

  const results: TargetResult[] = [];
  await inParallel(targets, async (target, index) => {
    const key = routes.targetKey(target);
    results[index] = await update(target, key).catch((thrown: unknown) => {
      const isStorageError = thrown instanceof StorageError;
      const cause = isStorageError ? thrown.cause : thrown;
      console.error(`rendering ${key} failed`, cause);
      const error = cause instanceof Error ? cause : new Error(String(cause));
      // The files of a photo have to leave the edge also if its page fails.
      const tags = target.kind === 'photo' ? photoFileTags(target.id) : [];
      return { key, tags, stored: false, error, isStorageError };
    });
  });
  return results;
}

/** The stored page is newer than the database itself. */
class RestoredDatabaseError extends Error {
  constructor() {
    super(
      'The stored page is newer than the database. If the database was restored, run a full rebuild.',
    );
    this.name = 'RestoredDatabaseError';
  }
}

/**
 * After a write that found a stored page with a higher version. That page comes from a later
 * publish, so it is fine. But if the version is higher than the database's own, the database
 * went back to an earlier state, for example after a restore, and every publish would lose
 * from now on. The site version then moves past it, and so do the pages in the queue. So no
 * request that already renders can take its pages off, whichever of them it lost, and all of
 * them render again.
 */
async function acceptNewer(deps: RenderDeps, stored: number): Promise<void> {
  if (stored <= deps.version || stored <= (await deps.repo.siteVersion())) return;
  await deps.repo.raiseSiteVersion(stored);
  throw new RestoredDatabaseError();
}

/**
 * Wraps a repository so that, for its lifetime, the full page list and recent changes are
 * read once, and filtered listings are computed from the full list in memory.
 */
function shareListings(repo: PublishDeps['repo']): PublishDeps['repo'] {
  let all: Promise<PageSummary[]> | undefined;
  const recent = new Map<number, Promise<RecentChange[]>>();
  const listAll = () => (all ??= repo.listPages());
  return new Proxy(repo, {
    get(target, property, receiver) {
      if (property === 'listPages') {
        return async (filter: PageFilter = {}) =>
          (await listAll()).filter(
            (p) =>
              (filter.area === undefined || p.area === filter.area) &&
              (filter.placeType === undefined || placeTypeSlugs(p).includes(filter.placeType)) &&
              (filter.tag === undefined || p.tags.includes(filter.tag)),
          );
      }
      if (property === 'recentChanges') {
        return (limit: number) => {
          let result = recent.get(limit);
          if (!result) recent.set(limit, (result = repo.recentChanges(limit)));
          return result;
        };
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** Renders one target from the database, or returns null if it does not exist. */
export async function renderTarget(
  deps: PublishDeps,
  target: RenderTarget,
): Promise<string | null> {
  const { config, repo } = deps;
  const ctx: VocabularyContext = { config, assets: deps.assets, vocabulary: deps.vocabulary };
  switch (target.kind) {
    case 'page': {
      const view = await loadPageView(deps, target.slug);
      return view ? renderPage(ctx, view) : null;
    }
    case 'home': {
      const [recent, pages] = await Promise.all([
        repo.recentChanges(HOME_RECENT_LIMIT),
        repo.listPages(),
      ]);
      return renderHome(ctx, { recent, pages });
    }
    case 'recent':
      return renderRecent(ctx, await repo.recentChanges(RECENT_LIMIT));
    case 'map-places':
      return renderMapPlaces(ctx, await repo.listPages());
    case 'offline':
      return renderOffline(ctx);
    case 'area-index':
      // Rendered even with no areas, so the navigation never leads to a missing page.
      return renderAreaIndex(ctx, await repo.listPages());
    case 'place-type-index':
      return renderPlaceTypeIndex(ctx, await repo.listPages());
    // An entry gets a page when pages name it or its description page exists (decision 0010).
    case 'area': {
      const area = findArea(deps.vocabulary, target.slug);
      if (!area) return null;
      const [all, page] = await Promise.all([
        repo.listPages(),
        loadPageView(deps, descriptionSlug('areas', target.slug)),
      ]);
      // A page that names a retired area counts under the area that replaces it.
      const pages = all.filter((p) => currentArea(deps.vocabulary, p.area) === area);
      if (!pages.length && !page) return null;
      return renderArea(ctx, { area, pages, ...(page ? { page } : {}) });
    }
    // Groups and place types share /types/<slug>, and `targetFromPath` gives back a
    // place-type target for both, so either kind renders whichever entry has the slug.
    case 'group':
    case 'place-type': {
      const placeType = findPlaceType(deps.vocabulary, target.slug);
      const group = placeType ? undefined : findGroup(deps.vocabulary, target.slug);
      if (!placeType && !group) return null;
      const page = await loadPageView(deps, descriptionSlug('types', target.slug));
      const withPage = page ? { page } : {};
      if (placeType) {
        const pages = (await repo.listPages()).filter((p) =>
          currentPlaceTypes(deps.vocabulary, p).includes(placeType),
        );
        if (!pages.length && !page) return null;
        return renderPlaceType(ctx, { placeType, pages, ...withPage });
      }
      if (!group) return null;
      const types = new Set(placeTypesOfGroup(deps.vocabulary, group.slug).map((t) => t.slug));
      const all = await repo.listPages();
      const pages = all.filter((p) =>
        currentPlaceTypes(deps.vocabulary, p).some((t) => types.has(t.slug)),
      );
      // A place type with a description page has a listing, so its group links to it.
      const descriptions = all.filter((p) => {
        const entry = parseEntrySlug(p.slug);
        return entry?.prefix === 'types' && types.has(entry.slug);
      });
      if (!pages.length && !page && !descriptions.length) return null;
      return renderGroup(ctx, { group, pages, descriptions, ...withPage });
    }
    case 'event-category-index':
      return renderEventCategoryIndex(ctx, await repo.listPages());
    case 'event-category': {
      const category = deps.vocabulary.eventCategories.find((e) => e.slug === target.slug);
      if (!category) return null;
      const [all, page] = await Promise.all([
        repo.listPages(),
        loadPageView(deps, descriptionSlug('events', target.slug)),
      ]);
      const pages = all.filter((p) =>
        currentEventCategories(deps.vocabulary, p.eventCategories).includes(category),
      );
      if (!pages.length && !page) return null;
      return renderEventCategory(ctx, { category, pages, ...(page ? { page } : {}) });
    }
    case 'tag-index':
      return renderTagIndex(ctx, await repo.listPages());
    case 'tag': {
      const tag = deps.vocabulary.tags.find((t) => t.slug === target.slug);
      if (!tag) return null;
      const [all, page] = await Promise.all([
        repo.listPages(),
        loadPageView(deps, descriptionSlug('tags', target.slug)),
      ]);
      const pages = all.filter((p) => currentTags(deps.vocabulary, p.tags).includes(tag));
      if (!pages.length && !page) return null;
      return renderTag(ctx, { tag, pages, ...(page ? { page } : {}) });
    }
    case 'photo': {
      const photo = await deps.photos.find(target.id);
      // For a photo that readers never saw, there is no page, as if nobody had uploaded it.
      if (!photo || !wasPublic(photo)) return null;
      return photo.status === 'published'
        ? renderPhotoPage(ctx, photo, await deps.photos.pagesWith(photo.id))
        : renderRemovedPhoto(ctx, photo.id);
    }
  }
}

/** A page's rendered body and backlinks, or null if the page does not exist. */
async function loadPageView(deps: PublishDeps, slug: string): Promise<PageView | null> {
  const { config, repo } = deps;
  const published = await loadPublished(repo, slug);
  if (!published) return null;
  const { page } = published;
  const source = published.source ?? '';
  const parsed = parsePageSource(source, config, deps.vocabulary);
  // A page whose stored source no longer validates (for example after a config change)
  // still renders its body, so content never disappears silently.
  const body = parsed.ok ? parsed.value.body : (splitFrontmatter(source)?.body ?? source);
  const linked = await repo.linksOf(page.slug);
  const [existing, photos, questions] = await Promise.all([
    repo.existingSlugs(linked),
    deps.photos.inPage(page.slug),
    deps.questions.openOnPage(page.slug, QUESTIONS_ON_PAGE),
  ]);
  const photo = photoLookup(photos, null);
  const mainPhoto = mainPhotoOf(source);
  const { html, hasText, excerpt } = renderMarkdown(body, {
    siteOrigin: config.site.origin,
    pageExists: (s) => s === page.slug || existing.has(s),
    entry: linkedEntries(routesFor(config), deps.vocabulary),
    photo,
    mainPhoto,
  });
  return {
    page,
    bodyHtml: html,
    hasText,
    excerpt,
    mainPhoto: mainPhoto === null ? undefined : photo(mainPhoto, 'main'),
    backlinks: await backlinksOf(deps, page.slug),
    questions,
  };
}

/** Pages that link to this page. A link to a retired entry counts for its replacement. */
async function backlinksOf(deps: PublishDeps, slug: string): Promise<PageLink[]> {
  const entry = parseEntrySlug(slug);
  if (!entry) return deps.repo.backlinks(slug);
  const slugs = slugsCountedUnder(deps.vocabulary, entry.prefix, entry.slug);
  const lists = await Promise.all(
    slugs.map((s) => deps.repo.backlinks(descriptionSlug(entry.prefix, s))),
  );
  if (lists.length === 1) return lists.flat();
  const bySlug = new Map(lists.flat().map((l) => [l.slug, l]));
  // Its own text can link to an entry that it replaced later.
  bySlug.delete(slug);
  return [...bySlug.values()].sort((a, b) =>
    a.title.localeCompare(b.title, deps.config.site.language),
  );
}

/** The cache tags of all files of a photo. */
export const photoFileTags = (id: string) => photoFilePaths(id).map(pathCacheTag);

/** Purges the tags, and returns false if that failed. */
export async function purge(deps: PublishDeps, tags: readonly string[]): Promise<boolean> {
  if (tags.length === 0) return true;
  try {
    await deps.purger.purgeTags([...new Set(tags)]);
    return true;
  } catch (error) {
    // The new HTML is already stored. A failed purge leaves the old copy at the edge until a
    // retry from the queue, or until its TTL runs out (see EDGE_TTL_SECONDS in serve.ts), so
    // it is logged, not fatal.
    (deps.onPurgeError ?? ((e) => console.error('cache purge failed', e)))(error);
    return false;
  }
}
