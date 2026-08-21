import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.spec.ts'],
    // e2e specs drive a real browser through Playwright and need `npx playwright
    // install chromium` plus a running target server. They are opt-in via
    // `npm run test:e2e` so that a bare `npm test` stays hermetic.
    exclude: ['test/**/*.e2e.spec.ts', 'node_modules/**'],
    environment: 'node',
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
