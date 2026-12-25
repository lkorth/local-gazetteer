import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // main.ts, offline.ts and times.ts work on the page. The end-to-end tests cover them in a browser.
      // index.ts only exports a file path for build scripts.
      exclude: ['src/main.ts', 'src/offline.ts', 'src/times.ts', 'src/index.ts'],
      thresholds: { lines: 95, functions: 95, branches: 90, statements: 95 },
    },
  },
});
