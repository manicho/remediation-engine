import type { EffectiveConfig } from '../domain/index.ts';

/** Default path exclusions: tests, vendored, generated and built files (docs §22.3). */
export const DEFAULT_PATH_EXCLUDES: readonly string[] = [
  'node_modules',
  'vendor',
  'dist',
  'build',
  'coverage',
  'test',
  'tests',
  '__tests__',
  '*.test.*',
  '*.spec.*',
  '*.min.js',
  'generated',
];

export const DEFAULT_CONFIG: EffectiveConfig = {
  version: 1,
  dependencies: {
    remediate: true,
    allowMinor: true,
    minReleaseAgeDays: 3,
    minSeverity: 'low',
    includeDevDependencies: true,
    allowedRegistryHosts: ['registry.npmjs.org'],
  },
  codeRemediation: { sqli: { enabled: true, maxChangedLines: 30, maxPerPullRequest: 5 } },
  detection: { xss: true, commandInjection: true, pathTraversal: true, secrets: true },
  paths: { exclude: DEFAULT_PATH_EXCLUDES },
  verification: { timeoutMinutes: 15 },
  agent: {
    provider: 'anthropic',
    model: 'claude-opus-5-6',
    effort: 'low',
    routing: { enabled: false, model: 'claude-sonnet-5-6', classes: ['typescript'] },
  },
  bots: { dependencyUpdateAuthors: ['dependabot[bot]', 'renovate[bot]'] },
  evidence: { artifactRetentionDays: 90 },
  publish: { identity: 'github-token' },
  debug: { logPrompts: false },
};
