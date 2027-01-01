import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Some tests try a change at every place of a text, which takes long on a busy machine.
    testTimeout: 30_000,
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
        'src/surface.ts',
        'src/visual-switch.ts',
        'src/visual-text.ts',
        'src/visual/change-button.ts',
        'src/visual/keep-in-view.ts',
        'src/visual/main.ts',
        'src/visual/photo-view.ts',
        'src/visual/reference-numbers.ts',
        'src/visual/tool-icons.ts',
        'src/visual/toolbar.ts',
        'src/index.ts',
      ],
      thresholds: { lines: 95, functions: 95, branches: 90, statements: 95 },
    },
  },
});
