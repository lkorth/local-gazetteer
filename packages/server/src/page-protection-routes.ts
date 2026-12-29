import type { GazetteerConfig, PageProtection } from '@local-gazetteer/core';
import { checkProtectionEdit, routesFor } from '@local-gazetteer/core';
import type { SentProtectionForm } from '@local-gazetteer/render';
import {
  PROTECTED_PATH,
  protectedPath,
  renderMessage,
  renderProtectedPages,
  renderProtection,
  renderUnsavedProtection,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import { mayProtectPages } from './accounts.js';
import { field } from './auth-routes.js';
import { D1PageProtection } from './page-protection.js';
import type { AppCtx, AppEnv } from './session.js';
import { appContext, csrfMatches, page, redirectToSignIn, requestRegion } from './session.js';
import { SLUG_PARAM } from './slug-param.js';

const CHANGES_OF_PAGE = 50;

/** The pages for protected pages (decision 0023). Only for moderators and admins. */
export function registerPageProtectionRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  app.use(`${PROTECTED_PATH}/*`, async (c, next) => {
    const session = c.get('session');
    // A form that a signed-out moderator sends comes back with its text.
    if (!session) return c.req.method === 'POST' ? next() : redirectToSignIn(c);
    if (!mayProtectPages(session.account)) return notAllowed(c, config);
    return next();
  });

  app.get(PROTECTED_PATH, async (c) =>
    page(
      c,
      renderProtectedPages(
        await appContext(c, config),
        await new D1PageProtection(c.env.DB).list(),
      ),
    ),
  );

  app.get(
    `${PROTECTED_PATH}/${SLUG_PARAM}`,
    async (c) => (await protectionPage(c, config, c.req.param('slug'))) ?? c.notFound(),
  );

  app.post(`${PROTECTED_PATH}/${SLUG_PARAM}`, async (c) => {
    const slug = c.req.param('slug');
    const body = await c.req.parseBody();
    const sent = {
      needsApproval: field(body.needs_approval),
      reason: field(body.reason),
      version: field(body.version),
    };
    const session = c.get('session');
    // Someone who is signed out gets back only what the form held, and nothing about the page.
    if (!session)
      return page(
        c,
        renderUnsavedProtection(await appContext(c, config), {
          slug,
          ...sent,
          errors: [
            'You’re signed out. Your text is still here. Sign in from another tab or window, then come back. Press the button once to refresh this form, then press it again to save your change.',
          ],
        }),
        401,
      );

    const protection = new D1PageProtection(c.env.DB);
    const show = async (status: 403 | 409 | 422, errors: string[]) =>
      (await protectionPage(c, config, slug, { ...sent, errors }, status)) ?? c.notFound();
    const conflict = async () => {
      // The form carries the current version now, so a second save goes through.
      sent.version = (await protection.find(slug))?.version ?? '';
      return show(409, [
        'Someone else changed this while you had it open. Your text is still here. Look at the changes below, then save again.',
      ]);
    };

    if (!csrfMatches(session, body.csrf))
      return show(403, [
        'Your session changed while this page was open. Check your text, then save again.',
      ]);
    const found = await protection.find(slug);
    if (!found) return c.notFound();
    if (sent.version !== found.version) return conflict();
    const checked = checkProtectionEdit(found, sent.needsApproval, sent.reason);
    if (!checked.ok) return show(422, checked.errors);
    const outcome = await protection.change(found, checked.needsApproval, {
      actorId: session.account.id,
      reason: checked.reason,
      region: requestRegion(c),
      now: new Date(),
      newId: () => crypto.randomUUID(),
    });
    if (outcome === 'not-moderator') return notAllowed(c, config, { withMenu: false });
    if (outcome === 'conflict') return conflict();
    return c.redirect(protectedPath(slug), 303);
  });
}

/** The page for the protection of one page, or null if there is no such page. */
async function protectionPage(
  c: AppCtx,
  config: GazetteerConfig,
  slug: string,
  sent?: SentProtectionForm,
  status: 200 | 403 | 409 | 422 = 200,
) {
  const protection = new D1PageProtection(c.env.DB);
  const [found, changes] = await Promise.all([
    protection.find(slug),
    protection.listChanges(slug, CHANGES_OF_PAGE + 1),
  ]);
  if (!found) return null;
  const view = {
    page: found,
    pagePath: routesFor(config).pagePath(slug),
    changes: changes.slice(0, CHANGES_OF_PAGE),
    hasOlderChanges: changes.length > CHANGES_OF_PAGE,
    ...(sent ? { sent: withoutOpposite(sent, found) } : {}),
  };
  return page(c, renderProtection(await appContext(c, config), view), status);
}

/**
 * The page offers only the opposite of what it has. If someone else was faster with the same
 * change, the form that comes back would undo it, so it is a new form without the reason.
 */
function withoutOpposite(sent: SentProtectionForm, found: PageProtection): SentProtectionForm {
  if (sent.needsApproval !== String(found.needsApproval)) return sent;
  return {
    needsApproval: sent.needsApproval,
    reason: '',
    version: found.version,
    errors: [
      found.needsApproval
        ? 'Someone else already protected this page, so there’s nothing left to do.'
        : 'Someone else already stopped protecting this page, so there’s nothing left to do.',
    ],
  };
}

async function notAllowed(c: AppCtx, config: GazetteerConfig, options?: { withMenu: boolean }) {
  return page(
    c,
    renderMessage(await appContext(c, config, options), {
      title: 'Only moderators and admins can protect pages',
      path: c.req.path,
      paragraphs: ['Moderators and admins choose the protected pages.'],
    }),
    403,
  );
}
