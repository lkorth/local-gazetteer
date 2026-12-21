import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/coverage/**',
      '**/.wrangler/**',
      '**/dist/**',
      '**/playwright-report/**',
      '**/test-results/**',
      'apps/example/public/assets/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    files: ['**/test/**/*.ts', '**/e2e/**/*.ts'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
  {
    // core is pure domain logic: no network, storage or browser globals.
    files: ['packages/core/src/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        ...[
          'fetch',
          'caches',
          'localStorage',
          'sessionStorage',
          'indexedDB',
          'XMLHttpRequest',
          'WebSocket',
          'navigator',
          'document',
          'window',
        ].map((name) => ({
          name,
          message: 'packages/core must not do I/O. Inject it through an interface.',
        })),
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['cloudflare:*', 'node:*', '@local-gazetteer/server', 'hono'],
              message: 'packages/core must stay free of runtime APIs.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly' } },
  },
);
