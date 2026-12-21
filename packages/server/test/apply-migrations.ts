import { testVocabulary } from '@local-gazetteer/core/testing';
import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach } from 'vitest';
import { D1VocabularyRepository } from '../src/vocabulary-repository.js';

// Every test starts from a fully migrated database that holds the test vocabulary, as after
// a bootstrap, and from empty storage. The audit log starts empty, so tests can count its
// rows. Tests of the bootstrap empty the vocabulary first.
beforeEach(async () => {
  await reset();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await new D1VocabularyRepository(env.DB).add(testVocabulary, {
    actorId: 'system',
    now: new Date('2026-01-01T00:00:00.000Z'),
    newId: (() => {
      let id = 0;
      return () => `audit-setup-${++id}`;
    })(),
  });
  await env.DB.exec('DELETE FROM audit_log');
});
