import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // These draw on the page. The end-to-end tests cover them in a browser.
      exclude: ['src/start.ts', 'src/map.ts', 'src/controls.ts', 'src/icons.ts', 'src/picker.ts'],
      thresholds: { lines: 95, functions: 95, branches: 90, statements: 95 },
    },
  },
});
