# Integration fixtures

Each directory is a tiny project used by `test/integration`. `base/` is the state of the base
branch; `head/` is overlaid on it to form the pull request. Lockfiles with known-vulnerable
packages and secrets are generated at test time (`test/helpers/repo-builder.ts`), never committed.
