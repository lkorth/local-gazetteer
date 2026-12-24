import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Some tests build and check every theme, which takes long on a busy machine.
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      thresholds: { lines: 95, functions: 95, branches: 90, statements: 95 },
    },
  },
});
