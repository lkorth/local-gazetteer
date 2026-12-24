import type { GazetteerConfig } from '@local-gazetteer/core';
import {
  RATE_LIMITS,
  SIGN_IN_TOKEN_TTL_MS,
  checkDisplayName,
  expiresAt,
  normalizeEmail,
  safeNextPath,
  secondsUntil,
  tokenState,
  waitInWords,
} from '@local-gazetteer/core';
import {
  html,
  renderAccount,
  renderDevMailbox,
  renderMessage,
  renderSignIn,
  renderSignInSent,
  renderVerify,
} from '@local-gazetteer/render';
import type { Hono } from 'hono';
import {
  D1AccountRepository,
  mayManageAccounts,
  mayManageTags,
  mayManageVocabulary,
  mayReview,
  randomToken,
  sha256Hex,
} from './accounts.js';
import { clientKey } from './client-key.js';
import { D1PageRepository } from './d1-repository.js';
import { DevMailbox } from './mail.js';
import { D1RateLimiter } from './rate-limiter.js';
import { D1VocabularyRepository } from './vocabulary-repository.js';
import type { AppCtx, AppEnv, WorkerOptions } from './session.js';
import {
  appContext,
  csrfMatches,
  endSession,
  isLocalDev,
  linkOrigin,
  page,
  requestRegion,
  resolveMailer,
  startSession,
} from './session.js';

const EMAIL_PERIOD_MS = RATE_LIMITS.signInPerEmail.periodSeconds * 1000;

/** Sign-in by email link, sign-out, and the development mailbox. */
export function registerAuthRoutes(
  app: Hono<AppEnv>,
  config: GazetteerConfig,
  options: WorkerOptions,
): void {
  app.get('/login', async (c) => {
    const next = c.req.query('next');
    // Already signed in: go where the sign-in would have led, or to the account page.
    if (c.get('session')) return c.redirect(next ? safeNextPath(next) : '/account', 303);
    const ctx = await appContext(c, config);
    return page(c, renderSignIn(ctx, { next: safeNextPath(next) }));
  });

  app.get('/account', async (c) => {
    const session = c.get('session');
    if (!session) return c.redirect(`/login?next=${encodeURIComponent('/account')}`, 303);
    const pendingReviews = mayReview(session.account)
      ? await new D1PageRepository(c.env.DB).countPendingRevisions()
      : null;
    const proposedTags = mayManageTags(session.account)
      ? await new D1VocabularyRepository(c.env.DB).countProposedTags()
      : null;
    return page(
      c,
      renderAccount(await appContext(c, config), {
        displayName: session.account.displayName,
        pendingReviews,
        managesVocabulary: mayManageVocabulary(session.account),
        managesAccounts: mayManageAccounts(session.account),
        ...(proposedTags === null ? {} : { proposedTags }),
      }),
    );
  });

  app.post('/login', async (c) => {
    const form = await c.req.parseBody();
    const ctx = await appContext(c, config);
    const next = safeNextPath(field(form.next));
    const typed = field(form.email);
    const email = normalizeEmail(typed);
    if (!email)
      return page(
        c,
        renderSignIn(ctx, {
          next,
          email: typed,
          errors: ['Enter a whole email address, such as name@example.com'],
        }),
        400,
      );

    const mailer = resolveMailer(c, options);
    if (!mailer)
      return page(
        c,
        renderMessage(ctx, {
          title: 'Sign-in is not available',
          path: '/login',
          paragraphs: [
            'This site cannot send email yet, so nobody can sign in. Ask the people who run it.',
          ],
        }),
        503,
      );

    const accounts = new D1AccountRepository(c.env.DB);
    const now = new Date();
    const refuse = (error: string, retryAfter?: number) => {
      if (retryAfter !== undefined) c.header('retry-after', String(retryAfter));
      return page(
        c,
        renderSignIn(ctx, { next, email, errors: [error] }),
        retryAfter === undefined ? 503 : 429,
      );
    };

    const token = randomToken();
    try {
      // Both limits are about the emails that leave the site. The development mailbox sends
      // none, so the many sign-ins of a developer or of the end-to-end tests do not count.
      const leavesSite = !(mailer instanceof DevMailbox);
      // A request counts for the client even if the limit of the address then refuses it:
      // otherwise one client could make the server write to D1 without end.
      if (leavesSite) {
        const key = await clientKey(c, 'sign-in', now);
        const slot = await new D1RateLimiter(c.env.DB).take(key, RATE_LIMITS.signInPerClient, now);
        if (!slot.allowed)
          return refuse(
            `Too many sign-in links were requested from your network. Try again in ${waitInWords(slot.retryAfter)}.`,
            slot.retryAfter,
          );
      }

      const staleBefore = new Date(now.getTime() - EMAIL_PERIOD_MS).toISOString();
      const stored = await accounts.createSignInToken({
        tokenHash: await sha256Hex(token),
        email,
        createdAt: now.toISOString(),
        expiresAt: expiresAt(now, SIGN_IN_TOKEN_TTL_MS),
        staleBefore,
        unlimited: !leavesSite,
      });
      if (!stored) {
        const oldest = await accounts.oldestSignInLinkSince(email, staleBefore);
        // With no link left to wait for, the oldest one aged out just now.
        const wait = oldest
          ? secondsUntil(new Date(Date.parse(oldest) + EMAIL_PERIOD_MS), now)
          : 60;
        return refuse(
          `Too many sign-in links were sent to this address in the last ${waitInWords(RATE_LIMITS.signInPerEmail.periodSeconds)}. Try again in ${waitInWords(wait)}.`,
          wait,
        );
      }
    } catch (error) {
      // Also when only the limit fails: without it, one client could make the site send any
      // number of emails to strangers. Everyone who is signed in already stays signed in.
      console.error('making a sign-in link failed, so no email was sent', error);
      return refuse('We cannot send sign-in links right now. Try again in a few minutes.');
    }
    const link = `${linkOrigin(c, config)}/login/verify?token=${token}&next=${encodeURIComponent(next)}`;
    try {
      await mailer.send({
        to: email,
        subject: `Sign in to ${config.site.name}`,
        text: `Open this link to sign in to ${config.site.name}:\n\n${link}\n\nThe link works once, for 15 minutes. If you did not ask to sign in, ignore this email.\n`,
      });
    } catch (error) {
      console.error('sending a sign-in email failed', error);
      return page(
        c,
        renderMessage(ctx, {
          title: 'The email could not be sent',
          path: '/login',
          paragraphs: [
            'Something went wrong while sending your sign-in link. Try again in a few minutes.',
          ],
        }),
        502,
      );
    }
    return page(c, renderSignInSent(ctx, { email, devMailbox: mailer instanceof DevMailbox }));
  });

  app.get('/login/verify', async (c) => {
    const ctx = await appContext(c, config);
    const token = c.req.query('token') ?? '';
    const next = safeNextPath(c.req.query('next'));
    const accounts = new D1AccountRepository(c.env.DB);
    const record = token ? await accounts.findSignInToken(await sha256Hex(token)) : null;
    if (!record || tokenState(record, new Date()) !== 'valid') return linkExpired(c, config);
    const newAccount = (await accounts.findByEmail(record.email)) === null;
    return page(c, renderVerify(ctx, { token, next, newAccount, email: record.email }));
  });

  app.post('/login/verify', async (c) => {
    const ctx = await appContext(c, config);
    const form = await c.req.parseBody();
    const token = field(form.token);
    const next = safeNextPath(field(form.next));
    const accounts = new D1AccountRepository(c.env.DB);
    const tokenHash = await sha256Hex(token);
    const record = token ? await accounts.findSignInToken(tokenHash) : null;
    if (!record || tokenState(record, new Date()) !== 'valid') return linkExpired(c, config);

    let account = await accounts.findByEmail(record.email);
    const displayName = field(form.display_name).trim();
    if (!account) {
      const errors = checkDisplayName(displayName);
      if (errors.length)
        return page(
          c,
          renderVerify(ctx, {
            token,
            next,
            newAccount: true,
            email: record.email,
            displayName,
            errors,
          }),
          422,
        );
    }
    // Only now is the link used up, so a mistake in the display name does not waste it.
    const email = await accounts.useSignInToken(tokenHash, new Date());
    if (!email) return linkExpired(c, config);
    // Said only after the link is used, which proves that the visitor owns the address. The
    // sign-in form itself never tells whether an address belongs to a suspended account.
    if (account?.status === 'suspended') return accountSuspended(c, config);
    // Two links for one new address can be used at the same moment. The second finds the
    // account the first created.
    account ??= await accounts.findByEmail(email);
    if (!account) {
      const createdAt = new Date().toISOString();
      try {
        account = await accounts.createAccount({
          id: crypto.randomUUID(),
          displayName,
          email,
          signupRegion: requestRegion(c),
          createdAt,
        });
      } catch (error) {
        const existing = /UNIQUE/i.test(String(error)) ? await accounts.findByEmail(email) : null;
        if (!existing) throw error;
        return (await startSession(c, existing))
          ? c.redirect(next, 303)
          : accountSuspended(c, config);
      }
      await accounts.audit({
        id: crypto.randomUUID(),
        actorId: account.id,
        action: 'account.signup',
        target: account.id,
        region: requestRegion(c),
        createdAt,
      });
    }
    // An admin can suspend the account at any moment before this.
    if (!(await startSession(c, account))) return accountSuspended(c, config);
    return c.redirect(next, 303);
  });

  app.post('/logout', async (c) => {
    const session = c.get('session');
    const form = await c.req.parseBody();
    if (session && csrfMatches(session, form.csrf)) await endSession(c, session);
    return c.redirect('/', 303);
  });

  app.get('/login/dev-mailbox', async (c) => {
    if (!isLocalDev(c)) return c.notFound();
    const messages = await new DevMailbox(c.env.CONTENT).list();
    return page(c, renderDevMailbox(await appContext(c, config), messages));
  });
}

async function accountSuspended(c: AppCtx, config: GazetteerConfig) {
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title: 'This account is suspended',
      path: '/login/verify',
      paragraphs: [
        'A suspended account cannot sign in or edit. If you think this is a mistake, contact the people who run this site.',
      ],
    }),
    403,
  );
}

async function linkExpired(c: AppCtx, config: GazetteerConfig) {
  return page(
    c,
    renderMessage(await appContext(c, config), {
      title: 'This sign-in link does not work',
      path: '/login/verify',
      paragraphs: [
        'A sign-in link works once, for 15 minutes. This one is used up or too old.',
        html`Ask for a new link on the <a href="/login">sign-in page</a>.`,
      ],
    }),
    400,
  );
}

/** A text field of a submitted form, or an empty string. */
export function field(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
