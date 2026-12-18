import { defineConfig } from 'vitest/config';

// Integration tests run the real analyzers (Opengrep, OSV-Scanner, gitleaks) on fixture repositories.
// They download the pinned tools (checksum-verified) and query OSV.dev, so they need network access.
export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts'],
    environment: 'node',
    testTimeout: 600_000,
    hookTimeout: 600_000,
    fileParallelism: false,
  },
});
