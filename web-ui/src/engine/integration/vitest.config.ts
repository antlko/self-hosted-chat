import { defineConfig } from 'vitest/config';

// Integration suite against the REAL Go backend + throwaway Postgres (docker). Run: npm run test:integration
export default defineConfig({
  root: new URL('../../../', import.meta.url).pathname,
  test: {
    environment: 'node',
    include: ['src/engine/integration/**/*.itest.ts'],
    globalSetup: ['src/engine/integration/globalSetup.ts'],
    testTimeout: 180_000,
    hookTimeout: 120_000,
    maxWorkers: 4,
  },
});
