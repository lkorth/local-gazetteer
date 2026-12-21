import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // main.ts wires the draft logic to the page. The end-to-end tests cover it in a browser.
      // index.ts only exports a file path for build scripts.
      exclude: ['src/main.ts', 'src/index.ts'],
      thresholds: { lines: 95, functions: 95, branches: 90, statements: 95 },
    },
  },
});
