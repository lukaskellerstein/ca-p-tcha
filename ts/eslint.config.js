import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      'packages/*/schema/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
  {
    // §7 guardrail. Math.random() cannot be seeded, so any use of it makes the
    // reproducibility requirement unsatisfiable and hides seed reuse.
    //
    // It covers the challenge apps as well as the libraries, and since spec 03
    // that is load-bearing rather than tidy: every challenge draws its instance
    // from a seed and publishes what it drew, so a run record can replay the
    // exact page an agent met. One Math.random() in a generator undoes that
    // silently — the seed is still recorded, and it no longer reproduces
    // anything. Where genuine entropy is wanted (a per-tab id, the seed itself
    // when none was supplied) the honest call is crypto.getRandomValues, whose
    // result is then recorded.
    // Scoped to the *challenge* apps, not all of them: which tile the capture
    // studio asks a human to click is UI, not generated content, and it says so
    // where it draws. A target's content is a different matter — it is what a
    // run record claims to be able to replay.
    files: [
      'packages/*/src/**/*.ts',
      'packages/*/src/**/*.tsx',
      'apps/target-*/src/**/*.ts',
      'apps/target-*/src/**/*.tsx',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[object.name='Math'][property.name='random']",
          message:
            'Math.random() is banned here (PIE §7, spec 03 §3.3). Use a seeded Rng from ' +
            '@pie/core for content, or crypto.getRandomValues for a seed you then record.',
        },
      ],
    },
  },
  {
    // @pie/core is the isomorphic half — it is what the React apps bundle.
    // A node: import here breaks every app, so it is an error rather than a
    // review comment.
    files: ['packages/core/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['node:*', 'playwright', 'ajv', 'ajv-formats'],
              message:
                '@pie/core must stay browser-safe: it is bundled by the apps. Node-only code belongs in @pie/lab.',
            },
            {
              group: ['@pie/lab', '@pie/lab/*'],
              message: '@pie/core cannot depend on @pie/lab — that is the wrong direction.',
            },
          ],
        },
      ],
    },
  },
  {
    // @pie/ui is bundled into challenge pages, so it lives under exactly the
    // same restrictions as @pie/core: no Node, and never the Node-only package.
    // A target that pulled in @pie/lab would be importing the thing measuring it.
    files: ['packages/ui/src/**/*.ts', 'packages/ui/src/**/*.tsx'],
    ...reactHooks.configs['recommended-latest'],
    rules: {
      ...reactHooks.configs['recommended-latest'].rules,
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['node:*', 'playwright', 'ajv', 'ajv-formats'],
              message: '@pie/ui is bundled by the challenge apps and must stay browser-safe.',
            },
            {
              group: ['@pie/lab', '@pie/lab/*'],
              message:
                '@pie/lab is Node-only, and a challenge page must not depend on the harness.',
            },
          ],
        },
      ],
    },
  },
  {
    // The apps may not reach into the Node-only package.
    files: ['apps/*/src/**/*.ts', 'apps/*/src/**/*.tsx'],
    ...reactHooks.configs['recommended-latest'],
    rules: {
      ...reactHooks.configs['recommended-latest'].rules,
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@pie/lab', '@pie/lab/*'],
              message:
                '@pie/lab is Node-only (Playwright, ajv, fs). Apps depend on @pie/core.',
            },
          ],
        },
      ],
    },
  },
  {
    // App test files run in Node and may read the repo's committed profiles.
    files: ['apps/*/src/**/*.spec.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    // The recorder is serialised into the page, so it runs in a DOM context.
    files: ['packages/core/src/capture/recorder.ts'],
    languageOptions: {
      globals: { window: 'readonly', document: 'readonly', PointerEvent: 'readonly' },
    },
  },
);
