import { defineConfig } from 'vitest/config';

// Runs the quality set against real PostgreSQL and MySQL servers (RE_PG_URL, RE_MYSQL_URL).
export default defineConfig({
  test: {
    include: ['test/db/**/*.test.ts'],
    environment: 'node',
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
