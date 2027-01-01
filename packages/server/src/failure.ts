import type { GazetteerConfig, PageFormFields, Vocabulary } from '@local-gazetteer/core';
import {
  REPORT_PATH,
  isValidSlug,
  parseEntrySlug,
  routesFor,
  suggestedTitle,
  tagsFromText,
  wordsFromSlug,
} from '@local-gazetteer/core';
import type { AppContext, HtmlValue } from '@local-gazetteer/render';
import {
  ACCOUNTS_PATH,
  ADD_ACCOUNT_PATH,
  ADD_PAGE_PATH,
  ALL_QUESTIONS_PATH,
  ANSWERS_ADMIN_PATH,
  BROKEN_LINKS_PATH,
  NAME_PATH,
  NEW_ANSWER_PATH,
  NEW_PHOTO_PATH,
  NEW_QUESTION_PATH,
  OWN_ANSWERS_PATH,
  OWN_PHOTOS_PATH,
  OWN_QUESTIONS_PATH,
  PASSKEYS_PATH,
  PASSKEY_SIGN_IN_PATH,
  PHOTOS_PATH,
  PROTECTED_PATH,
  REPORTS_PATH,
  VERSIONS_ADMIN_PATH,
  TAGS_PATH,
  UPDATE_PATH,
  VOCABULARY_PATH,
  html,
  renderAddPage,
  renderEditor,
  renderMessage,
  renderPhotoForm,
  renderSendAgain,
} from '@local-gazetteer/render';
import { matchedRoutes } from 'hono/route';
import { field } from './auth-routes.js';
import { loadAssets } from './deps.js';
import { choicesFromForm } from './editor-merge.js';
import { editorView, fieldsFromForm, tickedQuestions } from './edit-routes.js';
import { photoFormOf } from './photo-form.js';
import type { AppCtx } from './session.js';
import { SessionUnavailableError, isSameOrigin, page } from './session.js';
import { ENTRY_PARAM, NEW_PARAM, SLUG_PARAM } from './slug-param.js';

/**
 * The answer to a request that failed, for example because the database does not answer. A person
 * gets a page, which keeps the text of the editor and of the forms in `SEND_AGAIN`. The API and
 * scripts get JSON. Nothing here reads the database or trusts the visitor: every page looks as it
 * does to someone signed out.
 */
export async function answerFailure(c: AppCtx, config: GazetteerConfig, error: Error) {
  const noSession = error instanceof SessionUnavailableError;
  console.error('unhandled error', noSession ? error.cause : error);
  const status = noSession ? 503 : 500;
  const wantsPage = (c.req.header('accept') ?? '').includes('text/html');
  if (wantsPage && !c.req.path.startsWith('/api/'))
    try {
      return page(c, await failurePage(c, config, noSession), status);
    } catch (second) {
      console.error('the error page failed too', second);
    }
  return c.json({ error: noSession ? 'unavailable' : 'internal_error' }, status, {
    'cache-control': 'no-store',
  });
}

/** The route that publishes and previews. It gives back the editor itself. */
const EDITOR = `/edit/${SLUG_PARAM}`;

/** True for a form that the editor sent, with "publish" or for a preview. */
export function isEditorForm(c: AppCtx): boolean {
  return matchedRoutes(c).some(({ method, path }) => method === 'POST' && path === EDITOR);
}

/**
 * The forms that the error page can send again. Each one holds something that a person typed or
 * decided. Each one also does nothing the second time if the first time worked before the failure:
 * it carries the version that it started from, the server refuses a repeat, or the repeat asks for
 * what is there already, as with a display name, a question, an answer, a report or an added
 * account. A restore that waits for review is stored a second time, and the second one replaces the
 * first. Only a report does anything for someone who is signed out. A test sends each form twice, as
 * an admin.
 *
 * Every other route gets a page without the fields, so a new route is safe until someone adds it.
 */
const SEND_AGAIN: ReadonlySet<string> = new Set([
  `${EDITOR}/revisions/:id/restore`,
  '/admin/review/:id',
  `${PHOTOS_PATH}/:id`,
  `${PHOTOS_PATH}/:id/correction`,
  `${OWN_PHOTOS_PATH}/:id/delete`,
  `${OWN_PHOTOS_PATH}/:id/correct`,
  `${OWN_PHOTOS_PATH}/:id/withdraw`,
  `${ALL_QUESTIONS_PATH}/:id`,
  NEW_QUESTION_PATH,
  `${OWN_QUESTIONS_PATH}/:id/withdraw`,
  `${ANSWERS_ADMIN_PATH}/:id`,
  NEW_ANSWER_PATH,
  `${OWN_ANSWERS_PATH}/:id/withdraw`,
  `${PROTECTED_PATH}/${SLUG_PARAM}`,
  `${VERSIONS_ADMIN_PATH}/:id`,
  BROKEN_LINKS_PATH,
  REPORT_PATH,
  REPORTS_PATH,
  NAME_PATH,
  ADD_ACCOUNT_PATH,
  `${ACCOUNTS_PATH}/:id/role`,
  `${ACCOUNTS_PATH}/:id/status`,
  UPDATE_PATH,
  TAGS_PATH,
  `${VOCABULARY_PATH}/defaults`,
  `${VOCABULARY_PATH}/new/${NEW_PARAM}`,
  `${VOCABULARY_PATH}/${ENTRY_PARAM}`,
  `${VOCABULARY_PATH}/${ENTRY_PARAM}/retire`,
]);

/** What to do after a form that the page cannot send again, where the general advice is wrong. */
const ADVICE: Readonly<Record<string, HtmlValue>> = {
  '/login': 'If no email arrives, wait a minute, then ask for a link again.',
  // The link can be used up, and the token in it is a secret.
  '/login/verify': html`Wait a minute, then open the link in your email again. If that doesn’t sign you in, <a href="/login">ask for a new link</a>.`,
  '/logout': html`You may still be signed in. Wait a minute, then sign out on <a href="/account">your account page</a>.`,
  [PASSKEY_SIGN_IN_PATH]: html`You’re not signed in with your passkey. Wait a minute, then <a href="/login">sign in again</a>.`,
  // The browser made the passkey already, so a second one would only confuse.
  [PASSKEYS_PATH]: html`The site may not have your new passkey. Wait a minute, then look at the list on <a href="/account">your account page</a> before you add one again.`,
  '/account/sign-out-others': html`Other browsers may still be signed in. Wait a minute, then look at <a href="/account">your account page</a>.`,
  [ACCOUNTS_PATH]: 'The search didn’t work. Wait a minute, then search again.',
};

async function failurePage(c: AppCtx, config: GazetteerConfig, noSession: boolean) {
  const { path } = c.req;
  const ctx: AppContext = {
    config,
    assets: await loadAssets(c.env),
    account: null,
    csrfToken: null,
  };
  const cause = noSession
    ? 'The site can’t read its database right now'
    : 'Something went wrong on the server';
  // Its form uses GET. The title is all that it holds, so it comes back filled in.
  const title = path === ADD_PAGE_PATH ? suggestedTitle(c.req.query('title')) : '';
  if (c.req.method !== 'POST' && title)
    return renderAddPage(ctx, {
      title,
      errors: [`${cause}. Your title is still here. Wait a minute, then press Continue again.`],
    });
  if (c.req.method !== 'POST')
    return renderMessage(ctx, {
      title: 'This page can’t be shown right now',
      path,
      paragraphs: [`${cause}. Wait a minute, then load the page again.`],
    });

  const routes = matchedRoutes(c).filter(({ method }) => method === 'POST');
  const isEditor = isEditorForm(c);
  // The app checks the origin of its form routes, from a list of paths. This does not rely on it.
  if (isSameOrigin(c) && (isEditor || routes.some((route) => SEND_AGAIN.has(route.path)))) {
    // A form can send a name more than once, for example for a set of boxes.
    const form = await c.req.parseBody({ all: true }).catch(() => ({}));
    const sent = Object.entries(form).flatMap(([name, value]) =>
      [value].flat().map((one): [string, string] => [name, field(one)]),
    );
    const nothingDone = noSession || (!c.get('session') && path !== REPORT_PATH);
    const slug = path.slice('/edit/'.length);
    if (isEditor && sent.length && routesFor(config).isValidStorageSlug(slug)) {
      const fields = Object.fromEntries(sent);
      // As the route decides it: anything else than a publish is a preview, and never writes.
      const isPublish = fields.action === 'publish';
      const outcome = !isPublish
        ? `${fields.action === 'combine' ? 'your choices aren’t in the text yet' : 'the preview failed'}. Nothing was published`
        : nothingDone
          ? 'nothing was published'
          : 'your edit may not have been published';
      return editorAgain(ctx, slug, fields, {
        takesPhotos: c.env.IMAGES !== undefined,
        error: `${cause}, so ${outcome}. Your text is still here. Wait a minute, then press ${isPublish ? 'Publish again' : fields.action === 'combine' ? 'Preview to use your choices' : 'Preview again'}. Until then, the menus offer only what you chose.`,
      });
    }
    const reason = nothingDone
      ? `${cause}, so nothing has changed.`
      : `${cause}, so your change may not be saved. If it was saved after all, sending it again changes nothing.`;
    return renderSendAgain(ctx, { path, reason, sent });
  }

  // A page cannot hold the file, so the person has to choose it again.
  if (isSameOrigin(c) && path === NEW_PHOTO_PATH) {
    const { fields, csrf, discardRest } = await photoFormOf(c);
    await discardRest();
    const outcome = noSession
      ? 'the photo isn’t saved'
      : 'your photo may not have been saved. Check your photos first';
    return renderPhotoForm(
      { ...ctx, csrfToken: csrf },
      { isOn: true, fields, errors: [`${cause}, so ${outcome}. Your text is still here.`] },
    );
  }

  const advice =
    ADVICE[path] ??
    (noSession
      ? 'Nothing has changed. Go back, wait a minute, then try again.'
      : 'Your change may be saved, or not. Go back, load the page again and look at what it shows before you try again.');
  return renderMessage(ctx, {
    title: 'Something went wrong',
    path,
    paragraphs: [`${cause}.`, advice],
  });
}

/**
 * The editor with the text that the author sent. What the page and the vocabulary hold is not
 * known, so the names come from the form. The form gets its own token back: when the session can
 * be read again, the token still has to match it.
 */
export function editorAgain(
  ctx: AppContext,
  slug: string,
  form: Record<string, string>,
  { takesPhotos, error }: { takesPhotos: boolean; error: string },
): string {
  const fields = fieldsFromForm(form);
  const base = field(form.base_revision_id) || null;
  const view = editorView(ctx.config, chosenVocabulary(fields), slug, null, fields, base);
  return renderEditor(
    { ...ctx, csrfToken: field(form.csrf) },
    {
      ...view,
      currentTitle: base ? fields.title || slug : null,
      ...(parseEntrySlug(slug) ? { entryName: fields.title || slug } : {}),
      takesPhotos,
      questions: { open: null, ticked: tickedQuestions(form) },
      waitingRevisionId: field(form.waiting_revision_id) || null,
      editSummary: field(form.edit_summary),
      choices: choicesFromForm(form),
      unsaved: true,
      errors: [error],
    },
  );
}

/** "old-town" → "Old Town": a guess at the name of an entry. */
function titleFromSlug(slug: string): string {
  return wordsFromSlug(slug).replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

/** Only what the form names, so that its menus show each choice as they did before. */
function chosenVocabulary(fields: PageFormFields): Vocabulary {
  const named = (slugs: readonly string[]) =>
    [...new Set(slugs.filter(isValidSlug))].map((slug) => ({ slug, name: titleFromSlug(slug) }));
  const group = { slug: 'chosen', name: 'Your choice', plural: 'Your choices' };
  return {
    areas: named([fields.area]),
    groups: [group],
    placeTypes: named([fields.placeType, ...fields.otherPlaceTypes]).map((type) => ({
      ...type,
      group: group.slug,
      terms: [],
    })),
    eventCategories: named(fields.eventCategories),
    tags: named(tagsFromText(fields.tags)),
  };
}
