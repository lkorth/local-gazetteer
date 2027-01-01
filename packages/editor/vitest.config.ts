import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // These files wire the logic to the page. The end-to-end tests cover them in a browser.
      // index.ts only exports a file path for build scripts.
      exclude: [
        'src/main.ts',
        'src/helpers.ts',
        'src/main-photo.ts',
        'src/photo-dialog.ts',
        'src/suggest-list.ts',
        'src/form-dialog.ts',
        'src/text-tools.ts',
        'src/index.ts',
      ],
      thresholds: { lines: 95, functions: 95, branches: 90, statements: 95 },
    },
  },
});
