import type {
  GazetteerConfig,
  PageFormFields,
  PageRecord,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  EMPTY_PAGE_FORM,
  diffHunks,
  diffLines,
  formFromSource,
  renderMarkdown,
  routesFor,
  sourceFromForm,
  splitFrontmatter,
} from '@local-gazetteer/core';
import type { EditorView } from '@local-gazetteer/render';
import {
  formatDateTime,
  html,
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
import { D1VocabularyRepository } from './vocabulary-repository.js';
import type { AppCtx, AppEnv } from './session.js';
import { appContext, csrfMatches, page, redirectToSignIn } from './session.js';

/** Revisions shown on a history page. */
const HISTORY_LIMIT = 200;

/** The editor, page history, single revisions and restore. */
export function registerEditRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  const routes = routesFor(config);

  app.get('/edit/:slug', async (c) => {
    const slug = c.req.param('slug');
    if (!routes.isValidPageSlug(slug)) return c.notFound();
    if (!c.get('session')) return redirectToSignIn(c);
    const repo = new D1PageRepository(c.env.DB);
    const existing = await repo.getPage(slug);
    const revision = existing ? await repo.getRevision(existing.currentRevisionId) : null;
    const fields = revision
      ? formFromSource(revision.source)
      : { ...EMPTY_PAGE_FORM, title: c.req.query('title')?.slice(0, 200) ?? titleFromSlug(slug) };
    const vocabulary = await new D1VocabularyRepository(c.env.DB).load();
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

  app.post('/edit/:slug', async (c) => {
    const slug = c.req.param('slug');
    if (!routes.isValidPageSlug(slug)) return c.notFound();
    const form = await c.req.parseBody();
    const repo = new D1PageRepository(c.env.DB);
    const existing = await repo.getPage(slug);
    const baseRevisionId = field(form.base_revision_id) || null;
    const vocabulary = await new D1VocabularyRepository(c.env.DB).load();
    const view: EditorView = {
      ...editorView(config, vocabulary, slug, existing, fieldsFromForm(form), baseRevisionId),
      editSummary: field(form.edit_summary),
      unsaved: true,
    };
    const ctx = await appContext(c, config);
    const show = (status: 200 | 401 | 403 | 409 | 422, extra: Partial<EditorView> = {}) =>
      page(c, renderEditor(ctx, { ...view, ...extra }), status);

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

    if (field(form.action) !== 'publish')
      return show(200, { preview: await preview(config, repo, slug, built.source) });

    const result = await submitRevision(
      await createPublishDeps(c.env, config, {
        origin: config.site.origin,
        cache: edgeCache(),
        vocabulary,
      }),
      {
        slug,
        source: built.source,
        summary: view.editSummary,
        author: await new D1AccountRepository(c.env.DB).standing(session.account),
        baseRevisionId,
      },
    );
    if (result.ok) return afterSubmit(c, config, session, slug, result);
    if (!result.conflict) return show(422, { errors: result.errors });

    // Someone else published first. Show what they changed, and let the author publish on
    // top of the new version once their text has those changes.
    const current = await repo.getPage(slug);
    const currentSource = current
      ? ((await repo.getRevision(current.currentRevisionId))?.source ?? '')
      : '';
    return show(409, {
      currentTitle: current?.title ?? null,
      baseRevisionId: current?.currentRevisionId ?? null,
      conflict: { hunks: diffHunks(diffLines(baseSource ?? '', currentSource)) },
    });
  });

  app.get('/edit/:slug/history', async (c) => {
    const slug = c.req.param('slug');
    if (!routes.isValidPageSlug(slug)) return c.notFound();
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

  app.get('/edit/:slug/revisions/:id', async (c) => {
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

  app.post('/edit/:slug/revisions/:id/restore', async (c) => {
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

    const result = await submitRevision(
      await createPublishDeps(c.env, config, { origin: config.site.origin, cache: edgeCache() }),
      {
        slug,
        source: record.source,
        summary: `Restored the version of ${formatDateTime(revision.createdAt, config)} by ${revision.authorName}`,
        author: await new D1AccountRepository(c.env.DB).standing(session.account),
        // The version the visitor saw when they chose to restore. If the page changed
        // since, the restore fails as a conflict instead of undoing the newer edit.
        baseRevisionId: field(form.base_revision_id) || existing.currentRevisionId,
      },
    );
    if (result.ok) return afterSubmit(c, config, session, slug, result);
    return page(
      c,
      renderMessage(await appContext(c, config), {
        title: 'This version could not be restored',
        path: c.req.path,
        paragraphs: [
          ...result.errors,
          html`<a href="/edit/${slug}/history">Back to the history</a>`,
        ],
      }),
      result.conflict ? 409 : 422,
    );
  });
}

/** After a successful edit: show the page, or explain that the edit waits for review. */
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
    return c.redirect(path, 303);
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

function editorView(
  config: GazetteerConfig,
  vocabulary: Vocabulary,
  slug: string,
  existing: PageRecord | null,
  fields: PageFormFields,
  baseRevisionId: string | null,
): EditorView {
  const routes = routesFor(config);
  const area = config.areas.find((a) => a.slug === slug);
  return {
    slug,
    pagePath: routes.pagePath(slug),
    currentTitle: existing?.title ?? null,
    vocabulary,
    ...(area ? { areaName: area.name } : {}),
    // An area page's title and type come from the configuration, whatever the form says.
    fields: area ? { ...fields, title: area.name, type: 'area', placeType: '', area: '' } : fields,
    baseRevisionId,
    editSummary: '',
    errors: [],
  };
}

function fieldsFromForm(form: Record<string, unknown>): PageFormFields {
  return {
    title: field(form.title),
    type: field(form.type),
    placeType: field(form.place_type),
    area: field(form.area),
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
  repo: D1PageRepository,
  slug: string,
  source: string,
): Promise<{ html: string; missingLinks: string[] }> {
  const routes = routesFor(config);
  // The source passed validation already, so the body is everything after the frontmatter.
  const body = splitFrontmatter(source)?.body ?? '';
  const { links } = renderMarkdown(body, { siteOrigin: config.site.origin });
  const existing = await repo.existingSlugs(links);
  const exists = (s: string) => s === slug || existing.has(s) || routes.isAreaSlug(s);
  const rendered = renderMarkdown(body, { siteOrigin: config.site.origin, pageExists: exists });
  return { html: rendered.html, missingLinks: links.filter((s) => !exists(s)) };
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
