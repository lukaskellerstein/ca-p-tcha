import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.spec.ts', 'apps/*/src/**/*.spec.ts'],
    // e2e specs drive a real browser and need the apps built; opt in via
    // `npm run test:e2e`, which builds them first.
    exclude: ['**/*.e2e.spec.ts', '**/node_modules/**', '**/dist/**'],
    environment: 'node',
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
