import js from '@eslint/js';
import boundaries from 'eslint-plugin-boundaries';
import tseslint from 'typescript-eslint';

/**
 * Allowed dependencies between modules (docs/MVP-IMPLEMENTATION.md §12).
 * `shared` holds cross-cutting utilities and may be imported by every module.
 * Cross-module imports must go through the target module's public `index.ts`.
 */
const allowed = {
  domain: [],
  shared: [],
  config: ['domain'],
  github: ['domain'],
  execution: ['domain'],
  analyzers: ['execution', 'domain'],
  delta: ['domain'],
  policy: ['domain'],
  agents: ['domain'],
  remediation: ['agents', 'execution', 'domain'],
  verification: ['analyzers', 'execution', 'domain'],
  publication: ['github', 'domain'],
  reporting: ['domain'],
  audit: ['execution', 'domain'],
  pipeline: [
    'config',
    'github',
    'execution',
    'analyzers',
    'delta',
    'policy',
    'remediation',
    'agents',
    'verification',
    'publication',
    'reporting',
    'audit',
    'domain',
  ],
};

/** `shared` is importable by every module except `domain` and itself (both depend on nothing). */
const crossDeps = (name, deps) =>
  name === 'domain' || name === 'shared' ? deps : [...deps, 'shared'];

export default tseslint.config(
  {
    ignores: ['dist/', 'node_modules/', 'coverage/', 'rules/', 'test/fixtures/', 'test/e2e/seed/'],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    files: ['**/*.ts'],
    plugins: { boundaries },
    settings: {
      'boundaries/elements': [{ type: 'module', pattern: 'src/*', capture: ['name'] }],
    },
    rules: {
      // The boundaries plugin only resolves imports with an explicit extension; forbid the rest.
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^\\.{1,2}/.*(?<!\\.(ts|json))$',
              message: 'Relative imports must use an explicit .ts (or .json) extension.',
            },
          ],
        },
      ],
      'boundaries/dependencies': [
        'error',
        {
          default: 'disallow',
          policies: [
            // Every module may import from itself (any internal file).
            {
              from: { element: { type: 'module' } },
              allow: {
                to: { element: { type: 'module', captured: { name: '{{ from.captured.name }}' } } },
              },
            },
            // Cross-module imports: only the declared dependencies, only via index.ts.
            ...Object.entries(allowed).map(([name, deps]) => ({
              from: { element: { type: 'module', captured: { name } } },
              allow: {
                to: {
                  element: {
                    type: 'module',
                    captured: { name: crossDeps(name, deps) },
                    fileInternalPath: 'index.ts',
                  },
                },
              },
              message: `Module "${name}" may only import [${crossDeps(name, deps).join(', ')}] through their public index.ts`,
            })),
          ],
        },
      ],
    },
  },
  {
    files: ['scripts/**/*.mjs', 'test/e2e/**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        Buffer: 'readonly',
        fetch: 'readonly',
        setTimeout: 'readonly',
      },
    },
  },
  {
    files: ['test/**/*.ts', 'scripts/**/*.ts', 'vitest.config.ts'],
    rules: { 'boundaries/dependencies': 'off' },
  },
);
