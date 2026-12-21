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
          bindings: { TEST_MIGRATIONS: migrations },
        },
      }),
    ],
    test: {
      setupFiles: ['./test/apply-migrations.ts'],
      coverage: {
        provider: 'istanbul' as const,
        include: ['src/**/*.ts'],
        thresholds: { lines: 90, functions: 90, branches: 80, statements: 90 },
      },
    },
  };
});
