import { RecordingPurger, testConfig, testVocabulary } from '@local-gazetteer/core/testing';
import { env } from 'cloudflare:workers';
import { D1PageRepository, R2HtmlStore } from '../src/index.js';
import type { PublishDeps, RevisionInput } from '../src/index.js';

export const ORIGIN = 'https://anytown.example';

export function makeDeps(
  overrides: Partial<PublishDeps> = {},
): PublishDeps & { purger: RecordingPurger } {
  let id = 0;
  let clock = Date.parse('2026-06-01T12:00:00.000Z');
  return {
    config: testConfig,
    assets: { stylesheets: ['/assets/theme-test.css'] },
    vocabulary: testVocabulary,
    repo: new D1PageRepository(env.DB),
    html: new R2HtmlStore(env.CONTENT),
    purger: new RecordingPurger(),
    now: () => new Date((clock += 60_000)),
    newId: () => `rev-${String(++id).padStart(4, '0')}`,
    ...overrides,
  } as PublishDeps & { purger: RecordingPurger };
}

export const admin = {
  id: 'system',
  trustLevel: 'admin',
  publishedEditCount: 0,
  status: 'active',
} as const;

export function source(fields: Record<string, string>, body = ''): string {
  const lines = Object.entries(fields).map(([k, v]) => `${k}: ${v}`);
  return `---\n${lines.join('\n')}\n---\n\n${body}`;
}

export function revision(
  slug: string,
  src: string,
  overrides: Partial<RevisionInput> = {},
): RevisionInput {
  return { slug, source: src, summary: 'test edit', author: admin, ...overrides };
}
