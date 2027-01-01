import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, 'migrations'));
  return {
    plugins: [
      cloudflareTest({
        main: './test/worker.ts',
        miniflare: {
          compatibilityDate: '2026-12-01',
          d1Databases: ['DB'],
          r2Buckets: ['CONTENT'],
          images: { binding: 'IMAGES' },
          ratelimits: {
            SEARCH_LIMITER: { namespace_id: '1001', simple: { limit: 120, period: 60 } },
          },
          bindings: { TEST_MIGRATIONS: migrations },
          // No test reaches the internet, whatever the code does.
          outboundService: () => new Response('No test may use the network', { status: 599 }),
        },
      }),
    ],
    test: {
      setupFiles: ['./test/apply-migrations.ts'],
      // Some tests make many D1 and R2 calls, which takes long on a busy machine.
      testTimeout: 30_000,
      coverage: {
        provider: 'istanbul' as const,
        include: ['src/**/*.ts'],
        thresholds: { lines: 90, functions: 90, branches: 80, statements: 90 },
      },
    },
  };
});
