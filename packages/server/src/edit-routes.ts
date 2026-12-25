import type {
  GazetteerConfig,
  PageFormFields,
  PageRecord,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  EMPTY_PAGE_FORM,
  describedEntry,
  diffHunks,
  diffLines,
  formFromSource,
  linkedEntries,
  parseEntrySlug,
  parsePageSource,
  replaceTitle,
  renderMarkdown,
  routesFor,
  sourceFromForm,
  splitFrontmatter,
} from '@local-gazetteer/core';
import type { EditorView } from '@local-gazetteer/render';
import {
  formatDateTime,
  html,
  problemTexts,
  renderEditor,
  renderHistory,
  renderMessage,
  renderRevision,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import type { Session } from './accounts.js';
import { D1AccountRepository, mayReview } from './accounts.js';
import { field } from './auth-routes.js';
import { D1PageRepository } from './d1-repository.js';
import { createPublishDeps } from './deps.js';
import type { RevisionResult } from './publish.js';
import { submitRevision } from './publish.js';
import { submitWithinLimit } from './rate-limiter.js';
import { D1VocabularyRepository } from './vocabulary-repository.js';
import type { AppCtx, AppEnv } from './session.js';
import { appContext, csrfMatches, page, redirectToSignIn } from './session.js';
import { SLUG_PARAM } from './slug-param.js';

/** Revisions shown on a history page. */
const HISTORY_LIMIT = 200;

/** The editor, page history, single revisions and restore. */
export function registerEditRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  const routes = routesFor(config);

  app.get(`/edit/${SLUG_PARAM}`, async (c) => {
    const slug = c.req.param('slug');
    if (!routes.isValidStorageSlug(slug)) return c.notFound();
    // An ordinary slug needs no vocabulary, so a signed-out visitor costs no database read.
    // The slug of a description page does: it is a 404 if the vocabulary has no such entry.
    if (!c.get('session') && routes.isValidPageSlug(slug)) return redirectToSignIn(c);
    const vocabulary = await new D1VocabularyRepository(c.env.DB).load();
    if (!isEditable(routes, vocabulary, slug)) return c.notFound();
    if (!c.get('session')) return redirectToSignIn(c);
    const repo = new D1PageRepository(c.env.DB);
    const existing = await repo.getPage(slug);
    const revision = existing ? await repo.getRevision(existing.currentRevisionId) : null;
    const fields = revision
      ? formFromSource(revision.source)
      : { ...EMPTY_PAGE_FORM, title: c.req.query('title')?.slice(0, 200) ?? titleFromSlug(slug) };
    const view = editorView(
      config,
      vocabulary,
      slug,
      existing,
      fields,
      existing?.currentRevisionId ?? null,
    );
    return page(c, renderEditor(await appContext(c, config), view));
  });

  app.post(`/edit/${SLUG_PARAM}`, async (c) => {
    const slug = c.req.param('slug');
    if (!routes.isValidStorageSlug(slug)) return c.notFound();
    const form = await c.req.parseBody();
    const repo = new D1PageRepository(c.env.DB);
    const existing = await repo.getPage(slug);
    const baseRevisionId = field(form.base_revision_id) || null;
    const vocabularies = new D1VocabularyRepository(c.env.DB);
    const vocabulary = await vocabularies.load();
    const viewOf = (current: Vocabulary, stored: PageRecord | null): EditorView => ({
      ...editorView(config, current, slug, stored, fieldsFromForm(form), baseRevisionId),
      editSummary: field(form.edit_summary),
      unsaved: true,
    });
    const view = viewOf(vocabulary, existing);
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
          'You are signed out. Your text is still here. Sign in from another tab or window, then come back and press Publish. The first press after signing in only refreshes this form, so press Publish once more.',
        ],
      });
    if (!csrfMatches(session, form.csrf))
      return show(403, {
        errors: [
          'Your session changed while you were editing. Check your text, then press Publish again.',
        ],
      });

    // A base from another page is no base: the publish then fails as a conflict.
    const base = baseRevisionId ? await repo.getRevision(baseRevisionId) : null;
    const baseSource = base?.slug === slug ? base.source : null;
    const built = sourceFromForm(view.fields, baseSource, config, vocabulary);
    if (!built.ok) return show(422, { errors: built.errors });
    // The slug and the kind of page must fit together before a preview too, for example
    // when the entry of a description page leaves the vocabulary during the edit.
    const parsed = parsePageSource(built.source, config, vocabulary);
    const slugErrors = parsed.ok
      ? routes.checkPage(slug, parsed.value.frontmatter, vocabulary)
      : parsed.errors;
    if (slugErrors.length) return show(422, { errors: slugErrors });

    if (field(form.action) !== 'publish')
      return show(200, { preview: await preview(config, vocabulary, repo, slug, built.source) });

    const result = await submitWithinLimit(c.env.DB, session.account, async () =>
      submitRevision(
        await createPublishDeps(c.env, config, {
          origin: config.site.origin,
          cache: edgeCache(),
          vocabulary,
          waitUntil: (promise) => c.executionCtx.waitUntil(promise),
        }),
        {
          slug,
          source: built.source,
          summary: view.editSummary,
          author: await new D1AccountRepository(c.env.DB).standing(session.account),
          baseRevisionId,
        },
      ),
    );
    if (result.ok) return afterSubmit(c, config, session, slug, result);
    if ('retryAfter' in result) {
      c.header('retry-after', String(result.retryAfter));
      return show(429, { errors: [...result.errors, 'Your text is still here.'] });
    }
    // The page or its entry can have changed during the publish. Fill in the form for the
    // current ones, so the title of a description page is the one that a second save needs.
    const [latest, current] = await Promise.all([vocabularies.load(), repo.getPage(slug)]);
    const refused = viewOf(latest, current);
    if (!result.conflict) return show(422, { errors: result.errors }, refused);

    // Someone else published first. Show what they changed, and let the author publish on
    // top of the new version once their text has those changes.
    const currentSource = current
      ? ((await repo.getRevision(current.currentRevisionId))?.source ?? '')
      : '';
    return show(
      409,
      {
        baseRevisionId: current?.currentRevisionId ?? null,
        conflict: { hunks: diffHunks(diffLines(baseSource ?? '', currentSource)) },
      },
      refused,
    );
  });

  app.get(`/edit/${SLUG_PARAM}/history`, async (c) => {
    const slug = c.req.param('slug');
    if (!routes.isValidStorageSlug(slug)) return c.notFound();
    const repo = new D1PageRepository(c.env.DB);
    const [existing, revisions] = await Promise.all([
      repo.getPage(slug),
      repo.pageHistory(slug, HISTORY_LIMIT),
    ]);
    if (revisions.length === 0) return c.notFound();
    return page(
      c,
      renderHistory(await appContext(c, config), {
        slug,
        title: existing?.title ?? slug,
        pagePath: routes.pagePath(slug),
        currentRevisionId: existing?.currentRevisionId ?? null,
        revisions,
      }),
    );
  });

  app.get(`/edit/${SLUG_PARAM}/revisions/:id`, async (c) => {
    const slug = c.req.param('slug');
    const repo = new D1PageRepository(c.env.DB);
    const summary = await repo.getRevisionSummary(c.req.param('id'));
    if (!summary || summary.slug !== slug) return c.notFound();
    const [existing, revision, parent] = await Promise.all([
      repo.getPage(slug),
      repo.getRevision(summary.id),
      summary.parentRevisionId ? repo.getRevision(summary.parentRevisionId) : null,
    ]);
    const isCurrent = existing?.currentRevisionId === summary.id;
    const session = c.get('session');
    // Rejected edits are often spam or abuse. Only reviewers see what they said.
    const hidden = summary.status === 'rejected' && !(session && mayReview(session.account));
    return page(
      c,
      renderRevision(await appContext(c, config), {
        slug,
        title: existing?.title ?? slug,
        pagePath: routes.pagePath(slug),
        revision: summary,
        hunks: hidden ? null : diffHunks(diffLines(parent?.source ?? '', revision?.source ?? '')),
        isCurrent,
        currentRevisionId: existing?.currentRevisionId ?? null,
        // A rejected or pending edit never went live, so it cannot come back this way.
        canRestore:
          Boolean(session) && existing !== null && !isCurrent && summary.status === 'published',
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
        source:
          name === undefined ? record.source : (replaceTitle(record.source, name) ?? record.source),
        summary: `Restored the version of ${formatDateTime(revision.createdAt, config)} by ${revision.authorName}`,
        author: await new D1AccountRepository(c.env.DB).standing(session.account),
        // The version the visitor saw when they chose to restore. If the page changed
        // since, the restore fails as a conflict instead of undoing the newer edit.
        baseRevisionId: field(form.base_revision_id) || existing.currentRevisionId,
      });
    });
    if (result.ok) return afterSubmit(c, config, session, slug, result);
    const limited = 'retryAfter' in result;
    if (limited) c.header('retry-after', String(result.retryAfter));
    return page(
      c,
      renderMessage(await appContext(c, config), {
        title: 'This version could not be restored',
        path: c.req.path,
        paragraphs: [
          ...problemTexts(config, result.errors),
          html`<a href="/edit/${slug}/history">Back to the history</a>`,
        ],
      }),
      limited ? 429 : result.conflict ? 409 : 422,
    );
  });
}

/** What people read when an edit is live but some pages could not be updated yet. */
export const UPDATES_LATER =
  'Some pages still show the old version. The site updates them on its own, usually within an hour. The edit itself is saved.';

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
        clearDraft: slug,
        paragraphs: [UPDATES_LATER, html`<a href="${path}">Go to the page</a>`],
      }),
    );
  }
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title: 'Thank you. Your edit waits for review',
      path: c.req.path,
      clearDraft: slug,
      paragraphs: [
        'The first edits of a new account wait until a trusted editor approves them. This keeps spam off the site. It usually takes a day or less.',
        html`Your edit is in the <a href="/edit/${slug}/history">page history</a>. After a few approved edits, your edits go live at once.`,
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
    area: field(form.area),
    addressStreet: field(form.address_street),
    addressLocality: field(form.address_locality),
    addressPostalCode: field(form.address_postal_code),
    lat: field(form.lat),
    lng: field(form.lng),
    tags: field(form.tags),
    summary: field(form.summary),
    body: field(form.body),
  };
}

/** The preview: the body rendered exactly as readers will see it, and its red links. */
async function preview(
  config: GazetteerConfig,
  vocabulary: Vocabulary,
  repo: D1PageRepository,
  slug: string,
  source: string,
): Promise<{ html: string; missingLinks: string[] }> {
  const entry = linkedEntries(routesFor(config), vocabulary);
  // The source passed validation already, so the body is everything after the frontmatter.
  const body = splitFrontmatter(source)?.body ?? '';
  const { links } = renderMarkdown(body, { siteOrigin: config.site.origin, entry });
  const pages = links.filter((s) => parseEntrySlug(s) === null);
  const existing = await repo.existingSlugs(pages);
  const exists = (s: string) => s === slug || existing.has(s);
  const rendered = renderMarkdown(body, {
    siteOrigin: config.site.origin,
    pageExists: exists,
    entry,
  });
  return { html: rendered.html, missingLinks: pages.filter((s) => !exists(s)) };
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

/** "elm-park" → "Elm Park": a first guess at the title of a new page. */
export function titleFromSlug(slug: string): string {
  return slug
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function edgeCache(): Cache | null {
  return typeof caches === 'undefined' ? null : caches.default;
}
