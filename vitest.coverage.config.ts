import { defineConfig } from 'vitest/config';

// Unit and integration tests together, with line coverage of the critical modules (RNF-10).
// CI runs it in the integration job, which has the real analyzers. Files run one at a time, as in
// the integration configuration, because they share the downloaded tools.
const critical = ['domain', 'policy', 'verification', 'delta', 'config'];

export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts', 'test/integration/**/*.test.ts'],
    environment: 'node',
    testTimeout: 600_000,
    hookTimeout: 600_000,
    fileParallelism: false,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text-summary', 'text'],
      thresholds: Object.fromEntries(critical.map((m) => [`src/${m}/**`, { lines: 80 }])),
    },
  },
});
