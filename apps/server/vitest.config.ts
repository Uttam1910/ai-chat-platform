import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    setupFiles: ['./tests/setup.ts'],
    // Integration tests share one Postgres database, so they run in a single
    // worker. Parallel files would truncate each other's fixtures mid-test.
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    testTimeout: 20_000,
    hookTimeout: 30_000,
    include: ['tests/**/*.test.ts'],
  },
});
