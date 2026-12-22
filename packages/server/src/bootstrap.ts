import type { GazetteerConfig, VocabularySeed } from '@local-gazetteer/core';
import {
  checkDisplayName,
  expiresAt,
  normalizeEmail,
  SIGN_IN_TOKEN_TTL_MS,
  vocabularyFromSeed,
} from '@local-gazetteer/core';
import { randomToken, sha256Hex } from './accounts.js';
import { D1VocabularyRepository } from './vocabulary-repository.js';

/** The account that owns imported and seeded content. Migration 0001 creates it. */
const SYSTEM_ACCOUNT_ID = 'system';

export interface BootstrapInput {
  /** The instance's seed, from `gazetteer.seed.ts`. Without one, the engine defaults apply. */
  seed?: VocabularySeed;
  /** The first admin. If the address has an account, that account becomes an admin. */
  admin?: { email: string; displayName: string };
  /** The origin of the printed sign-in link. Defaults to the configured origin. */
  linkOrigin?: string;
  now: Date;
  newId: () => string;
}

export interface BootstrapResult {
  /** Number of vocabulary entries loaded. */
  entries: number;
  /** A one-time sign-in link for the admin, if `admin` was given. */
  signInLink?: string;
}

/**
 * Starts an instance (decision 0010): loads the seed into an empty vocabulary, and creates
 * the first admin with a sign-in link. Throws, and changes nothing, if the database already
 * holds a vocabulary or the seed is not valid.
 */
export async function bootstrapInstance(
  db: D1Database,
  config: GazetteerConfig,
  input: BootstrapInput,
): Promise<BootstrapResult> {
  const vocabulary = vocabularyFromSeed(input.seed);
  const origin = linkOrigin(input.linkOrigin ?? config.site.origin);
  const email = input.admin ? normalizeEmail(input.admin.email) : null;
  if (input.admin) {
    const problems = checkDisplayName(input.admin.displayName);
    if (!email) problems.unshift(`"${input.admin.email}" is not an email address`);
    if (problems.length) throw new Error(`The admin is not valid: ${problems.join('; ')}`);
  }
  const repo = new D1VocabularyRepository(db);
  const done = await db.prepare('SELECT 1 FROM instance_bootstrap').first();
  if (done || !(await repo.isEmpty()))
    throw new Error(
      'This database already holds a vocabulary or ran the bootstrap. It runs only once.',
    );
  const at = input.now.toISOString();
  const change = { actorId: SYSTEM_ACCOUNT_ID, now: input.now, newId: input.newId };
  // The marker row goes first. If another bootstrap got there first, the whole batch fails.
  const statements = [
    db.prepare('INSERT INTO instance_bootstrap (id, bootstrapped_at) VALUES (1, ?)').bind(at),
    ...repo.addStatements(vocabulary, change),
  ];
  const { areas, groups, placeTypes, eventCategories, tags } = vocabulary;
  const entries = [areas, groups, placeTypes, eventCategories, tags].flat().length;
  if (!input.admin || !email) {
    await db.batch(statements);
    return { entries };
  }

  const displayName = input.admin.displayName.trim();
  const existing = await db
    .prepare('SELECT id, status FROM users WHERE email = ?')
    .bind(email)
    .first<{ id: string; status: string }>();
  // A suspended account is never promoted (docs/security.md), and it cannot sign in.
  if (existing && existing.status !== 'active')
    throw new Error(`The account of ${email} is suspended. Choose another admin.`);
  const adminId = existing?.id ?? input.newId();
  const token = randomToken();
  // One transaction: a failure leaves the database as it was, so the command can run again.
  await db.batch([
    ...statements,
    existing
      ? db
          // If the account was suspended meanwhile, a trigger aborts the whole batch.
          .prepare(`UPDATE users SET trust_level = 'admin' WHERE id = ?`)
          .bind(adminId)
      : db
          .prepare(
            `INSERT INTO users (id, display_name, email, trust_level, status, created_at)
             VALUES (?, ?, ?, 'admin', 'active', ?)`,
          )
          .bind(adminId, displayName, email, at),
    db
      .prepare(
        `INSERT INTO audit_log (id, actor_id, action, target, ip_region, created_at)
         VALUES (?, ?, 'account.make-admin', ?, NULL, ?)`,
      )
      .bind(input.newId(), SYSTEM_ACCOUNT_ID, adminId, at),
    db
      .prepare(
        `INSERT INTO email_tokens (token_hash, email, purpose, created_at, expires_at)
         VALUES (?, ?, 'sign-in', ?, ?)`,
      )
      .bind(await sha256Hex(token), email, at, expiresAt(input.now, SIGN_IN_TOKEN_TTL_MS)),
  ]);
  return { entries, signInLink: `${origin}/login/verify?token=${token}&next=%2F` };
}

/** The origin of an http or https URL. Throws for anything else, before bootstrap writes. */
function linkOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`The link origin "${value}" is not a URL`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new Error(`The link origin "${value}" must start with https:// or http://`);
  return url.origin;
}
