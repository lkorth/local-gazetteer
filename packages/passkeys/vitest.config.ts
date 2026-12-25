import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // One test bundles the script, which takes long on a busy machine.
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // main.ts asks the browser for passkeys. The end-to-end tests cover it with a virtual one.
      exclude: ['src/main.ts'],
      thresholds: { lines: 95, functions: 95, branches: 90, statements: 95 },
    },
  },
});
