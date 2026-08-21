import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.e2e.spec.ts'],
    environment: 'node',
    // A browser round trip per trial; the lab specs run tens of trials.
    testTimeout: 600_000,
    hookTimeout: 600_000,
    fileParallelism: false,
  },
});
