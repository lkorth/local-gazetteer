import type {
  GazetteerConfig,
  PageFormFields,
  PageRecord,
  RevisionSummary,
  StoredRevision,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  EMPTY_PAGE_FORM,
  canHideVersions,
  canReadEdit,
  canReadHiddenVersions,
  describedEntry,
  formFromSource,
  isQuestionId,
  isSimilarTitle,
  linkedEntries,
  mainPhotoOf,
  needsModerator,
  parseEntrySlug,
  parsePageSource,
  photoPath,
  replaceTitle,
  renderMarkdown,
  routesFor,
  slugify,
  sourceFromForm,
  splitFrontmatter,
  suggestedTitle,
  titleMatchExpression,
  wordsFromSlug,
} from '@local-gazetteer/core';
import type {
  AddPageView,
  EditorQuestions,
  EditorView,
  FoundPages,
  Preview,
} from '@local-gazetteer/render';
import {
  ADD_PAGE_PATH,
  ANSWERS_PREFIX,
  addPagePath,
  editToAnswerPath,
  editPath,
  formatDateTime,
  html,
  problemTexts,
  renderAddPage,
  renderEditor,
  renderHistory,
  renderMessage,
  renderRevision,
  revisionPath,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import type { Account, Session } from './accounts.js';
import { D1AccountRepository, mayProtectPages } from './accounts.js';
import { field } from './auth-routes.js';
import { D1PageRepository } from './d1-repository.js';
import { D1PhotoRepository } from './photo-repository.js';
import { lookUpPhotos, photoChoices, photosOfSource } from './photos-in-text.js';
import { createPublishDeps } from './deps.js';
import type { MergeBase, MergedView } from './editor-merge.js';
import { choicesFromForm, mergedView } from './editor-merge.js';
import { titleInSource } from './own-edits.js';
import { D1AnswerRepository } from './answer-repository.js';
import { D1QuestionRepository } from './question-repository.js';
import type { RevisionResult } from './publish.js';
import type { PublishedPage } from './revision-text.js';
import { changesFrom, loadPublished } from './revision-text.js';
import { CANNOT_RESTORE_HIDDEN, submitRevision } from './publish.js';
import { checkLinks } from './link-warnings.js';
import { maySearch, submitWithinLimit } from './rate-limiter.js';
import { D1VocabularyRepository } from './vocabulary-repository.js';
import type { AppCtx, AppEnv } from './session.js';
import { appContext, csrfMatches, page, redirectToSignIn } from './session.js';
import { SLUG_PARAM } from './slug-param.js';
import { WaitingEdits } from './waiting-edits.js';

/** Revisions shown on a history page. */
const HISTORY_LIMIT = 200;

/** Similar pages shown before someone starts a new one. */
const SIMILAR_LIMIT = 5;

/** Search results that the similar pages are chosen from, because many share only a common word. */
const SIMILAR_CANDIDATES = 30;

/** The editor, page history, single revisions and restore. */
export function registerEditRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  const routes = routesFor(config);

  // Starts a new page: from the title to the editor, unless the site has such a page already. It
  // changes nothing, so the title comes in the address and survives the sign-in.
  app.get(ADD_PAGE_PATH, async (c) => {
    const typed = c.req.query('title');
    const title = suggestedTitle(typed);
    if (!c.get('session')) return redirectToSignIn(c, addPagePath(title));
    const show = async (view: Omit<AddPageView, 'title'>, status: 200 | 422 = 200) =>
      page(c, renderAddPage(await appContext(c, config), { title, ...view }), status);
    if (typed === undefined) return show({});

    const slug = slugify(title);
    const error = !title
      ? 'Type a title for the page.'
      : !slug
        ? 'This title needs at least one letter from a to z or a digit, because the page’s web address comes from it. Add the name in Latin letters. You can take it out of the title on the next page.'
        : !routes.isValidPageSlug(slug)
          ? `This title would give the page the web address “/${slug}”, which the site uses itself. Add a word that says more, for example the name of a street.`
          : null;
    if (error) return show({ errors: [error] }, 422);

    const found = await findPages(c, slug, title);
    return found ? show({ found }) : c.redirect(editPath(slug, title), 303);
  });

  app.get(`/edit/${SLUG_PARAM}`, async (c) => {
    const slug = c.req.param('slug');
    if (!routes.isValidStorageSlug(slug)) return c.notFound();
    // An ordinary slug needs no vocabulary, so a signed-out visitor costs no database read.
    // The slug of a description page does: it is a 404 if the vocabulary has no such entry.
    const suggested = suggestedTitle(c.req.query('title'));
    // Someone who answers a question finds it ticked, also after signing in.
    const asked = c.req.query('question') ?? '';
    const answered = isQuestionId(asked) ? asked : null;
    const here = (title = '') =>
      answered === null
        ? editPath(slug, title)
        : editToAnswerPath({ pageSlug: slug, id: answered });
    if (!c.get('session') && routes.isValidPageSlug(slug))
      return redirectToSignIn(c, here(suggested));
    const vocabulary = await new D1VocabularyRepository(c.env.DB).load();
    if (!isEditable(routes, vocabulary, slug)) return c.notFound();
    // The title of a description page comes from its entry.
    const account = c.get('session')?.account;
    if (!account) return redirectToSignIn(c, here());
    const repo = new D1PageRepository(c.env.DB);
    const [published, waits, waiting, questions] = await Promise.all([
      loadPublished(repo, slug),
      waitsForModerator(repo, account, slug),
      WaitingEdits.load(c.env.DB, config, account, slug),
      questionsFor(c, slug, answered === null ? [] : [answered]),
    ]);
    const existing = published?.page ?? null;
    const source = published?.source ?? null;
    const stored = source === null ? undefined : formFromSource(source);
    // Someone goes on from their own edit that waits. A second one from the published text would
    // compete with it.
    const own = await waiting.start(existing);
    const merged =
      own?.outdated && published
        ? await mergedView(repo, config, vocabulary, {
            slug,
            base: own.outdated.base ?? 'new-page',
            current: published,
            mine: own,
            viewerId: account.id,
            since: 'sent',
            choices: {},
          })
        : null;
    const fields = merged?.fields ??
      own?.fields ??
      stored ?? { ...EMPTY_PAGE_FORM, title: suggested || wordsFromSlug(slug) };
    const view = editorView(
      config,
      vocabulary,
      slug,
      existing,
      fields,
      merged ? merged.baseRevisionId : (existing?.currentRevisionId ?? null),
    );
    return page(
      c,
      renderEditor(await appContext(c, config), {
        ...view,
        needsModerator: waits,
        takesPhotos: c.env.IMAGES !== undefined,
        photos: await photoChoices(
          new D1PhotoRepository(c.env.DB),
          config,
          fields,
          account,
          source,
        ),
        // The new version keeps what the edit answers, unless the author takes a tick away.
        questions: { ...questions, ticked: [...questions.ticked, ...(own?.questionIds ?? [])] },
        ...(stored && { stored }),
        ...(merged && { ...changedView(merged, { isOpening: true }), errors: merged.errors }),
        waitingRevisionId: own?.id ?? null,
        waiting: waiting.view(existing, own?.id ?? null),
      }),
    );
  });

  app.post(`/edit/${SLUG_PARAM}`, async (c) => {
    const slug = c.req.param('slug');
    if (!routes.isValidStorageSlug(slug)) return c.notFound();
    const form = await c.req.parseBody();
    const questionIds = tickedQuestions(form);
    const chosen = choicesFromForm(form);
    const repo = new D1PageRepository(c.env.DB);
    const viewer = c.get('session')?.account;
    const [published, waits, waiting, questions] = await Promise.all([
      loadPublished(repo, slug),
      waitsForModerator(repo, viewer, slug),
      viewer ? WaitingEdits.load(c.env.DB, config, viewer, slug) : null,
      questionsFor(c, slug, questionIds),
    ]);
    const start = {
      baseRevisionId: field(form.base_revision_id) || null,
      waitingRevisionId: field(form.waiting_revision_id) || null,
    };
    const startedFrom = await waiting?.find(start.waitingRevisionId);
    // A reviewer approved the edit that the form started from. The text has all of it, so that is
    // no conflict. If it went live together with newer changes, those are all that the text lacks.
    if (startedFrom?.status === 'published' || startedFrom?.combinedAs) {
      start.baseRevisionId = startedFrom.id;
      start.waitingRevisionId = null;
    }
    const { baseRevisionId, waitingRevisionId } = start;
    const vocabularies = new D1VocabularyRepository(c.env.DB);
    const vocabulary = await vocabularies.load();
    const fields = fieldsFromForm(form);
    const photos = new D1PhotoRepository(c.env.DB);
    const existing = published?.page ?? null;
    const source = published?.source ?? null;
    const choices = viewer ? await photoChoices(photos, config, fields, viewer, source) : [];
    const viewOf = (
      current: Vocabulary,
      record: PageRecord | null,
      source: string | null,
    ): EditorView => ({
      ...editorView(config, current, slug, record, fields, baseRevisionId),
      ...(source !== null && { stored: formFromSource(source) }),
      needsModerator: waits,
      takesPhotos: c.env.IMAGES !== undefined,
      photos: choices,
      questions,
      waitingRevisionId,
      choices: chosen,
      ...(waiting && { waiting: waiting.view(record, waitingRevisionId) }),
      editSummary: field(form.edit_summary),
      unsaved: true,
    });
    const view = viewOf(vocabulary, existing, source);
    const ctx = await appContext(c, config);
    const show = (
      status: 200 | 401 | 403 | 409 | 422 | 429,
      extra: Partial<EditorView> = {},
      shown = view,
    ) => page(c, renderEditor(ctx, { ...shown, ...extra }), status);

    // Never lose the author's text: every problem shows the form again, filled in.
    const session = c.get('session');
    if (!session)
      return show(401, {
        errors: [
          'You’re signed out. Your text is still here. Sign in from another tab or window, then come back. Press Publish to refresh this form, then press it again to publish your edit.',
        ],
      });
    if (!csrfMatches(session, form.csrf))
      return show(403, {
        errors: [
          'Your session changed while you were editing. Check your text, then press Publish again.',
        ],
      });

    // A version of another page, or one that never went live, is no base: the publish then fails as a
    // conflict. Not everyone may read the text of a rejected edit, and a comparison shows its lines.
    const named = baseRevisionId ? await repo.getRevision(baseRevisionId) : null;
    const isOwnCombined = named?.combinedAs !== undefined && named.authorId === session.account.id;
    const base = named?.slug === slug && (wentLive(named) || isOwnCombined) ? named : null;
    const isNew = baseRevisionId === null;
    const baseSource = !base || base.hidden ? null : base.source;
    const built = sourceFromForm(view.fields, baseSource, config, vocabulary);
    if (!built.ok) return show(422, { errors: built.errors });
    // The slug and the kind of page must fit together before a preview too, for example
    // when the entry of a description page leaves the vocabulary during the edit.
    const parsed = parsePageSource(built.source, config, vocabulary);
    const slugErrors = parsed.ok
      ? routes.checkPage(slug, parsed.value.frontmatter, vocabulary)
      : parsed.errors;
    if (slugErrors.length) return show(422, { errors: slugErrors });

    /** The form after someone else changed the page, with the changes of both where that works. */
    const merge = (current: PublishedPage, before: MergeBase, latest = vocabulary) =>
      mergedView(repo, config, latest, {
        slug,
        base: before,
        current,
        mine: { source: built.source, fields: view.fields },
        viewerId: session.account.id,
        since: startedFrom?.status === 'pending' ? 'sent' : 'opened',
        choices: chosen,
      });

    /**
     * Shows the page as it is now. Everything is read again, because the page, its entry, its
     * protection or the role of the author can have changed during the request. So the title of a
     * description page is the one that a second save needs.
     */
    const showAgain = async (errors: readonly string[] | null) => {
      const [latest, current, account, before, sent] = await Promise.all([
        vocabularies.load(),
        loadPublished(repo, slug),
        new D1AccountRepository(c.env.DB).find(session.account.id),
        // Someone can have hidden it during the publish.
        base && repo.getRevision(base.id),
        waiting?.find(waitingRevisionId),
      ]);
      // A reviewer approved the edit during the request. The page has it, so the text starts from
      // there. Otherwise the author would have to choose between their own words.
      const approved = sent && (wentLive(sent) || sent.combinedAs) ? sent : null;
      const refused = {
        ...viewOf(latest, current?.page ?? null, current?.source ?? null),
        questions: await questionsFor(c, slug, questionIds),
        needsModerator: await waitsForModerator(repo, account, slug),
        ...(approved && { waitingRevisionId: null }),
      };
      if (errors) return show(422, { errors }, refused);
      if (!current)
        return show(409, { baseRevisionId: null, conflict: { hunks: changesFrom(before, '') } });
      // Someone else published first. The author sees what came of both, and publishes that on top of
      // the new version.
      const merged = await merge(current, approved ?? (isNew ? 'new-page' : before), latest);
      const { fields, baseRevisionId, errors: problems } = merged;
      const isIncomplete = action === 'combine' || Object.keys(chosen).length > 0;
      return show(
        409,
        {
          // A description page has its title from the current name of its entry.
          fields: editorView(config, latest, slug, current.page, fields, baseRevisionId).fields,
          baseRevisionId,
          errors: problems,
          photos: await photoChoices(photos, config, fields, session.account, current.source),
          ...changedView(merged, { isIncomplete }),
        },
        refused,
      );
    };

    const action = field(form.action);
    const isMoved = published !== null && published.page.currentRevisionId !== baseRevisionId;
    if (action === 'combine' && isMoved) return showAgain(null);
    if (action !== 'publish') {
      const merged = isMoved ? await merge(published, isNew ? 'new-page' : base) : null;
      // The author answered everything and wants to see the result.
      if (merged?.merge?.isChosen) return showAgain(null);
      return show(200, {
        ...(merged?.merge?.conflicts.length && { merge: merged.merge }),
        preview: await preview(
          config,
          vocabulary,
          { repo, photos },
          session.account,
          slug,
          built.source,
        ),
      });
    }

    /** The questions that the new version answers. */
    let answers = questionIds;
    /** The edit that the new version replaces. */
    let knownEdit = waitingRevisionId;
    /** Answers a form that would add nothing to the author's edit that waits, or miss a part of it. */
    const answerFor = async (known: WaitingEdits | null) => {
      const sent = await known?.find(known.own?.id ?? null);
      // Someone can have reviewed it since.
      if (!known?.own || sent?.status !== 'pending' || sent.hidden) return null;
      const isKnown = sent.id === waitingRevisionId;
      const isOpen = (id: string) => questions.open?.some((question) => question.id === id);
      const ticked = (ids: readonly string[] = []) => [...new Set(ids)].filter(isOpen).sort();
      // A form that doesn't know the edit can't have taken a tick of it away.
      const all = isKnown ? questionIds : [...questionIds, ...(sent.questionIds ?? [])];
      if (sent.source !== built.source) {
        if (isKnown) return null;
        // Read again, because someone can have hidden it during this request.
        const before = startedFrom ?? base;
        return show(409, {
          waitingRevisionId: sent.id,
          questions: { ...questions, ticked: all },
          conflict: {
            hunks: changesFrom(before && (await repo.getRevision(before.id)), sent.source),
            source: known.own,
          },
        });
      }
      answers = all;
      knownEdit = sent.id;
      // On a newer base, the same text is an edit that a reviewer can approve again.
      const isSame =
        !known.goesLive &&
        !isMoved &&
        sent.parentRevisionId === baseRevisionId &&
        ticked(all).join() === ticked(sent.questionIds).join();
      if (!isSame) return null;
      if (isKnown)
        return show(422, { errors: ['You haven’t changed anything since you sent this edit.'] });
      // The button was pressed twice.
      return afterSubmit(c, config, session, slug, {
        ok: true,
        status: 'pending',
        revisionId: sent.id,
        needsModerator: waits,
      });
    };
    const early = await answerFor(waiting);
    if (early) return early;

    const result = await submitWithinLimit(c.env.DB, session.account, async () => {
      const deps = await createPublishDeps(c.env, config, {
        origin: config.site.origin,
        cache: edgeCache(),
        vocabulary,
        waitUntil: (promise) => c.executionCtx.waitUntil(promise),
      });
      const author = await new D1AccountRepository(c.env.DB).standing(session.account);
      const submit = (base: string | null) =>
        submitRevision(deps, {
          slug,
          source: built.source,
          summary: view.editSummary,
          author,
          baseRevisionId: base,
          waitingRevisionId: knownEdit,
          questionIds: answers,
        });
      const first = await submit(baseRevisionId);
      if (first.ok || !first.conflict || waitingRevisionId === null) return first;
      // A reviewer approved the edit that the form started from during this request.
      const page = await repo.getPage(slug);
      return page?.currentRevisionId === waitingRevisionId ? submit(waitingRevisionId) : first;
    });
    if (result.ok) return afterSubmit(c, config, session, slug, result);
    if ('otherVersion' in result) {
      // Two requests at the same moment. The other one was first.
      const late = await answerFor(
        await WaitingEdits.load(c.env.DB, config, session.account, slug),
      );
      return late ?? show(409, { errors: result.errors });
    }
    if ('retryAfter' in result) {
      c.header('retry-after', String(result.retryAfter));
      return show(429, { errors: [...result.errors, 'Your text is still here.'] });
    }
    return showAgain(result.conflict ? null : result.errors);
  });

  app.get(`/edit/${SLUG_PARAM}/history`, async (c) => {
    const slug = c.req.param('slug');
    if (!routes.isValidStorageSlug(slug)) return c.notFound();
    const repo = new D1PageRepository(c.env.DB);
    const [existing, revisions, answered] = await Promise.all([
      repo.getPage(slug),
      repo.pageHistory(slug, HISTORY_LIMIT),
      new D1QuestionRepository(c.env.DB).answeredOnPage(slug),
    ]);
    if (revisions.length === 0) return c.notFound();
    // The title of a page that is not published is in its edits. A rejected one can be abuse, and
    // everyone can open this page.
    const waiting = existing
      ? undefined
      : revisions.find((r) => r.status === 'pending' && !r.replaced);
    const record = waiting && (await repo.getRevision(waiting.id));
    const session = c.get('session');
    const protects = existing !== null && session !== null && mayProtectPages(session.account);
    return page(
      c,
      renderHistory(await appContext(c, config), {
        slug,
        title:
          existing?.title ?? titleInSource(!record || record.hidden ? '' : record.source, slug),
        pagePath: existing && routes.pagePath(slug),
        currentRevisionId: existing?.currentRevisionId ?? null,
        revisions: revisions.map((r) => asRead(r, session?.account ?? null)),
        answered,
        ...(protects && { protection: { needsApproval: await repo.needsApproval(slug) } }),
      }),
    );
  });

  app.get(`/edit/${SLUG_PARAM}/revisions/:id`, async (c) => {
    const slug = c.req.param('slug');
    const repo = new D1PageRepository(c.env.DB);
    const summary = await repo.getRevisionSummary(c.req.param('id'));
    if (!summary || summary.slug !== slug) return c.notFound();
    const [existing, revision, parent, answered] = await Promise.all([
      repo.getPage(slug),
      repo.getRevision(summary.id),
      summary.parentRevisionId ? repo.getRevision(summary.parentRevisionId) : null,
      new D1QuestionRepository(c.env.DB).answeredBy(summary.id),
    ]);
    const isCurrent = existing?.currentRevisionId === summary.id;
    const session = c.get('session');
    const visitor = session?.account ?? null;
    // Someone can have hidden or rejected it between the two queries.
    const isHidden = summary.hidden === true || revision?.hidden === true;
    const status = revision?.status ?? summary.status;
    const edit = asRead({ ...summary, status, hidden: isHidden }, visitor);
    const text =
      revision && !revision.hidden && canReadEdit(edit, visitor) ? revision.source : null;
    const photos =
      text === null
        ? null
        : await photosOfSource(new D1PhotoRepository(c.env.DB), config, text, visitor);
    // A rejected or pending edit never went live, so it cannot come back this way.
    const canRestore =
      session !== null &&
      existing !== null &&
      !isCurrent &&
      summary.status === 'published' &&
      text !== null;
    return page(
      c,
      renderRevision(await appContext(c, config), {
        slug,
        title: existing?.title ?? titleInSource(text ?? '', slug),
        pagePath: existing && routes.pagePath(slug),
        revision: edit,
        hunks: text === null ? null : changesFrom(parent, text),
        previousIsHidden: text !== null && parent?.hidden === true,
        ...(visitor &&
          canHideVersions(visitor.trustLevel) && {
            hiding: !edit.hidden
              ? 'hide'
              : canReadHiddenVersions(visitor.trustLevel)
                ? 'read'
                : 'see-why',
          }),
        photos,
        answered,
        isCurrent,
        currentRevisionId: existing?.currentRevisionId ?? null,
        canRestore,
        needsModerator: canRestore && (await waitsForModerator(repo, session.account, slug)),
        replacesOwn:
          canRestore &&
          (await repo.waitingRevisions(slug)).some((r) => r.authorId === session.account.id),
      }),
    );
  });

  app.post(`/edit/${SLUG_PARAM}/revisions/:id/restore`, async (c) => {
    const slug = c.req.param('slug');
    const session = c.get('session');
    const form = await c.req.parseBody();
    const back = `/edit/${slug}/revisions/${c.req.param('id')}`;
    if (!session) return c.redirect(`/login?next=${encodeURIComponent(back)}`, 303);
    // A stale form, for example from before a new sign-in: show the revision again.
    if (!csrfMatches(session, form.csrf)) return c.redirect(back, 303);
    const repo = new D1PageRepository(c.env.DB);
    const revision = await repo.getRevisionSummary(c.req.param('id'));
    const [existing, record] = await Promise.all([
      repo.getPage(slug),
      revision ? repo.getRevision(revision.id) : null,
    ]);
    if (
      !revision ||
      !record ||
      revision.slug !== slug ||
      revision.status !== 'published' ||
      !existing
    )
      return c.notFound();
    const failed = async (status: 409 | 422 | 429, errors: readonly string[]) =>
      page(
        c,
        renderMessage(await appContext(c, config), {
          title: 'This version couldn’t be restored',
          path: c.req.path,
          paragraphs: [
            ...problemTexts(config, errors),
            html`<a href="/edit/${slug}/history">Back to the history</a>`,
          ],
        }),
        status,
      );
    if (record.hidden) return failed(409, [CANNOT_RESTORE_HIDDEN]);
    const { source } = record;

    const result = await submitWithinLimit(c.env.DB, session.account, async () => {
      const deps = await createPublishDeps(c.env, config, {
        origin: config.site.origin,
        cache: edgeCache(),
        waitUntil: (promise) => c.executionCtx.waitUntil(promise),
      });
      // An old version of a description page can carry an old name of its entry. The restore
      // keeps the old text under the current name.
      const name = describedEntry(deps.vocabulary, slug)?.entry.name;
      return submitRevision(deps, {
        slug,
        source: name === undefined ? source : (replaceTitle(source, name) ?? source),
        restores: revision.id,
        // Without the name of the author, because a summary never changes and a name can go.
        summary: `Restored the version of ${formatDateTime(revision.createdAt, config)}`,
        author: await new D1AccountRepository(c.env.DB).standing(session.account),
        // The version the visitor saw when they chose to restore. If the page changed
        // since, the restore fails as a conflict instead of undoing the newer edit.
        baseRevisionId: field(form.base_revision_id) || existing.currentRevisionId,
      });
    });
    // The text of a draft was not sent here, so the browser keeps every draft.
    if (result.ok) return afterSubmit(c, config, session, slug, result, { fromEditor: false });
    const limited = 'retryAfter' in result;
    if (limited) c.header('retry-after', String(result.retryAfter));
    return failed(limited ? 429 : result.conflict ? 409 : 422, result.errors);
  });
}

/** True for a version that readers saw as the page. */
const wentLive = ({ status }: StoredRevision) => status === 'published' || status === 'reverted';

/**
 * What the form says about the changes of someone else. `isOpening` is true while nobody sent the form
 * yet, and `isIncomplete` if an answer to it may be missing.
 */
function changedView(
  { merge, conflict }: MergedView,
  { isOpening = false, isIncomplete = false },
): Pick<EditorView, 'merge' | 'conflict' | 'choices'> {
  if (!merge) return { choices: {}, ...(conflict && { conflict }) };
  const isOpen = merge.conflicts.length > 0;
  return {
    merge: { ...merge, isOpening, isIncomplete: isIncomplete && isOpen },
    // The answers are in the text now.
    ...(!isOpen && { choices: {} }),
  };
}

/** What a page about the edit may say to this visitor. The summary is a part of what its author wrote. */
const asRead = (edit: RevisionSummary, visitor: Account | null): RevisionSummary =>
  canReadEdit(edit, visitor) ? edit : { ...edit, summary: null };

/** True if an edit of this page by the visitor waits for a moderator, as `submitRevision` decides. */
async function waitsForModerator(
  repo: D1PageRepository,
  account: Account | null | undefined,
  slug: string,
): Promise<boolean> {
  if (!account) return false;
  const needsApproval = await repo.needsApproval(slug);
  return needsModerator(account.trustLevel, { needsApproval });
}

/** What the site has already for a new page with this title, or null to go straight to the editor. */
async function findPages(c: AppCtx, slug: string, title: string): Promise<FoundPages | null> {
  const repo = new D1PageRepository(c.env.DB);
  const existing = await repo.getPage(slug);
  if (existing) return { kind: 'exists', page: existing };
  const waiting = await repo.waitingRevisions(slug);
  const isOwn = waiting.some((r) => r.authorId === c.get('session')?.account.id);
  if (waiting.length) return { kind: 'waiting', slug, isOwn };

  // The rest is only a hint, so a problem with it never stops the author. It counts as a search.
  const match = titleMatchExpression(title);
  if (!match || !(await maySearch(c))) return null;
  try {
    const candidates = await repo.search(match, title, {}, SIMILAR_CANDIDATES, {
      index: 'typing',
      snippetWords: 0,
    });
    const results = candidates
      .filter((result) => isSimilarTitle(title, result.page.title))
      .slice(0, SIMILAR_LIMIT);
    if (!results.length) return null;
    const vocabulary = await new D1VocabularyRepository(c.env.DB).load();
    return { kind: 'similar', slug, results, vocabulary };
  } catch (error) {
    console.error('the search for similar pages failed, so the author goes on', error);
    return null;
  }
}

/** What people read when an edit is live but some pages could not be updated yet. */
export const UPDATES_LATER =
  'Some pages still show the old version. The site updates them automatically, usually within an hour. The edit itself is saved.';

/**
 * After a successful edit: show the page, or explain that some pages will change later or
 * that the edit waits for review.
 */
async function afterSubmit(
  c: AppCtx,
  config: GazetteerConfig,
  session: Session,
  slug: string,
  result: Extract<RevisionResult, { ok: true }>,
  { fromEditor = true } = {},
) {
  const path = routesFor(config).pagePath(slug);
  if (result.status === 'published') {
    await new D1AccountRepository(c.env.DB).recordPublishedEdit(
      session.account.id,
      config.moderation,
    );
    if (result.waiting.length === 0) return c.redirect(path, 303);
    return page(
      c,
      renderMessage(await appContext(c, config), {
        title: 'Your edit is published',
        path: c.req.path,
        ...(fromEditor && { clearDraft: slug }),
        paragraphs: [UPDATES_LATER, html`<a href="${path}">Go to the page</a>`],
      }),
    );
  }
  const published = await new D1PageRepository(c.env.DB).getPage(slug);
  const next = [
    html`<a href="${revisionPath(slug, result.revisionId)}">See the edit you sent</a>. If you want to change something, <a href="${editPath(slug)}">keep working on your edit</a>.`,
    ...(published ? [html`<a href="${path}">Back to “${published.title}”</a>`] : []),
  ];
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title: 'Thank you. Your edit is waiting for review',
      path: c.req.path,
      ...(fromEditor && { clearDraft: slug }),
      paragraphs: result.needsModerator
        ? [
            'Every change to this page needs approval. Readers see your edit after a moderator or an admin approves it.',
            ...next,
          ]
        : [
            'The first edits of a new account need approval from a trusted editor. This keeps spam off the site. It usually takes a day or less.',
            'After a few approved edits, your edits go live right away on most pages.',
            ...next,
          ],
    }),
  );
}

export function editorView(
  config: GazetteerConfig,
  vocabulary: Vocabulary,
  slug: string,
  existing: PageRecord | null,
  fields: PageFormFields,
  baseRevisionId: string | null,
): EditorView {
  const routes = routesFor(config);
  const name = describedEntry(vocabulary, slug)?.entry.name;
  return {
    slug,
    pagePath: routes.pagePath(slug),
    currentTitle: existing?.title ?? null,
    vocabulary,
    ...(name !== undefined ? { entryName: name } : {}),
    // A description page's title and type come from its entry, whatever the form says.
    fields:
      name !== undefined
        ? {
            ...fields,
            title: name,
            type: 'description',
            placeType: '',
            otherPlaceTypes: [],
            eventCategories: [],
            former: '',
            area: '',
            addressStreet: '',
            addressLocality: '',
            addressPostalCode: '',
          }
        : fields,
    baseRevisionId,
    editSummary: '',
    errors: [],
  };
}

/** The open questions about a page and their answers, for the editor. */
async function questionsFor(
  c: AppCtx,
  slug: string,
  ticked: readonly string[],
): Promise<EditorQuestions> {
  const [{ questions }, answers] = await Promise.all([
    new D1QuestionRepository(c.env.DB).openOnPage(slug),
    new D1AnswerRepository(c.env.DB).onPage(slug),
  ]);
  return { open: questions, answers, ticked };
}

/** The most questions that one edit can answer. Nobody ticks that many. */
const MOST_ANSWERED = 100;

/** The ids of the questions that the author ticked in the editor. */
export function tickedQuestions(form: Record<string, unknown>): string[] {
  return Object.keys(form)
    .filter((name) => name.startsWith(ANSWERS_PREFIX))
    .map((name) => name.slice(ANSWERS_PREFIX.length))
    .filter(isQuestionId)
    .slice(0, MOST_ANSWERED);
}

export function fieldsFromForm(form: Record<string, unknown>): PageFormFields {
  return {
    title: field(form.title),
    type: field(form.type),
    placeType: field(form.place_type),
    // One choice per menu: other_place_type_1, other_place_type_2 and so on.
    otherPlaceTypes: Object.keys(form)
      .filter((name) => /^other_place_type_\d+$/.test(name))
      .map((name) => field(form[name])),
    eventCategories: Object.keys(form)
      .filter((name) => /^event_category_\d+$/.test(name))
      .map((name) => field(form[name])),
    former: field(form.former),
    area: field(form.area),
    addressStreet: field(form.address_street),
    addressLocality: field(form.address_locality),
    addressPostalCode: field(form.address_postal_code),
    lat: field(form.lat),
    lng: field(form.lng),
    mainPhoto: field(form.main_photo),
    pastedMainPhoto: field(form.main_photo_address),
    tags: field(form.tags),
    summary: field(form.summary),
    body: field(form.body),
  };
}

/**
 * The preview: the main photo and the body as readers will see them, and what they name in vain. The
 * author also sees a photo of theirs that waits, with a note about it.
 */
async function preview(
  config: GazetteerConfig,
  vocabulary: Vocabulary,
  { repo, photos }: { repo: D1PageRepository; photos: D1PhotoRepository },
  viewer: Account,
  slug: string,
  source: string,
): Promise<Preview> {
  const routes = routesFor(config);
  const entry = linkedEntries(routes, vocabulary);
  // The source passed validation already, so the body is everything after the frontmatter.
  const body = splitFrontmatter(source)?.body ?? '';
  const wikiLinks = new Set<string>();
  const named = renderMarkdown(body, {
    siteOrigin: config.site.origin,
    entry,
    pageExists: (s) => Boolean(wikiLinks.add(s)),
  });
  const mainPhoto = mainPhotoOf(source);
  const pages = named.links.filter((s) => parseEntrySlug(s) === null);
  const [existing, photo] = await Promise.all([
    repo.existingSlugs(pages),
    lookUpPhotos(photos, mainPhoto ? [mainPhoto, ...named.photos] : named.photos, viewer),
  ]);
  const exists = (s: string) => s === slug || existing.has(s);
  const rendered = renderMarkdown(body, {
    siteOrigin: config.site.origin,
    pageExists: exists,
    entry,
    photo,
    mainPhoto,
    prefixSections: true,
  });
  const main = mainPhoto === null ? undefined : photo(mainPhoto, 'main');
  return {
    mainPhoto: main,
    html: rendered.html,
    hasText: rendered.hasText,
    ...(await checkLinks({ repo, config, vocabulary }, slug, named, wikiLinks, exists)),
    missingPhotos: [
      ...(mainPhoto !== null && !main ? [photoPath(mainPhoto)] : []),
      ...rendered.missingPhotos,
    ],
  };
}

/**
 * A slug someone can start a page under: an ordinary page, or the description page of an
 * entry in the vocabulary. Pages that exist already keep their history routes either way.
 */
function isEditable(
  routes: ReturnType<typeof routesFor>,
  vocabulary: Vocabulary,
  slug: string,
): boolean {
  return routes.isValidPageSlug(slug) || describedEntry(vocabulary, slug) !== undefined;
}

export function edgeCache(): Cache | null {
  return typeof caches === 'undefined' ? null : caches.default;
}
