import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['node_modules/**', 'data/**', 'lab/**', 'app/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  {
    // §7 guardrail. Math.random() cannot be seeded, so any use of it under src/
    // makes the reproducibility requirement unsatisfiable and hides seed reuse.
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[object.name='Math'][property.name='random']",
          message:
            'Math.random() is banned under src/ (PIE §7). Use an explicitly seeded Rng from src/core/prng.ts.',
        },
      ],
    },
  },
  {
    // The recorder is serialised into the page, so it runs in a DOM context and
    // is allowed to reference browser globals that Node does not have.
    files: ['src/capture/recorder.ts', 'app/**/*.js'],
    languageOptions: {
      globals: {
        window: 'readonly',
        document: 'readonly',
        performance: 'readonly',
        PointerEvent: 'readonly',
      },
    },
  },
);
