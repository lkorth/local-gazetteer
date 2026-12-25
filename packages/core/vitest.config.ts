import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Some tests render hundreds of small pages, which takes long on a busy machine.
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/testing/**'],
      thresholds: { lines: 95, functions: 95, branches: 90, statements: 95 },
    },
  },
});
