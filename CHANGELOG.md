# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- App mode (`publish.identity: github-app`): a GitHub App of the adopter opens the pull requests
  with the fixes, so their checks run without approval. `app-manifest.json` and
  `scripts/create-app.mjs` create the App.
- `remediation-outcome.json`: whether the pull request with the fixes was merged or closed, with
  the model behind each fix. Fix commits name their model and prompt.
- The run record and the report name the model that was asked and gave no fix.

### Changed

- An answer of the model cut at the token limit is not requested, and paid for, again.
- A rejected API key is reported as such.
- SQL queries whose text no input can change (constants, generated placeholders, converted
  numbers, names quoted by the driver) are no longer reported. The report says how many were left
  out.

### Fixed

- The report showed zero Actions minutes. It now estimates them from the time of each job.

### Security

- A `.npmrc` of the pull request could make npm run a program in the jobs that build and verify the
  patches. Those jobs now refuse git dependencies and keep only a few settings of that file.
- A pull request can no longer silence its own findings: `nosemgrep` and `gitleaks:allow` comments
  and the ignore files of the analyzers have no effect. Use `paths.exclude`, read from the base
  branch.
- Values escaped for SQL before reaching the query, through a variable, a property or a local
  function, are recognised without asking the model, and no fix is attempted.
- No fix is attempted in statements that take no parameters, or for values already escaped for
  SQL, where binding them would break the query.
- Fixes of `query()` in `mysql2` pass values as text, so that an object in a request body cannot
  be expanded into SQL by versions below 3.17.
- The analysis and the verified patches are pinned by SHA-256 job outputs, and the workflow no
  longer restores a tool cache, so that code of a pull request cannot alter what gets published.

### Added

- SQL injection remediation for `pg` and `mysql2`: a `propose` job that asks an Anthropic model
  for a replacement of the query call only, without checkout or permissions; deterministic
  checks that accept it only when nothing else changes and the parameterized query is equivalent;
  one `fix(security)` commit per finding; token and cost accounting in the report.
- Dynamic verification (`verify-dynamic`): install, build, typecheck and tests of the fixed code
  in a job without secrets or write access, a baseline comparison to tell regressions from
  pre-existing failures, and minor dependency upgrades when build and tests pass.
- Deterministic dependency remediation: minimal OSV-clean target version, jump
  classification, range-style preservation, in-range transitive fixes, and explicit
  abstention codes; static verification (patch integrity, scope and registry allowlist,
  lockfile resolution, finding gone, no new findings) in a read-only `verify-static` job.
- Second pull request with one `fix(deps)` commit per dependency, traceability trailers, a
  stable branch, stale-head and foreign-commit protection, and a `cleanup` job that removes it
  when the original pull request is closed.
- Detection end to end: Opengrep, OSV-Scanner and gitleaks adapters with pinned,
  checksum-verified binaries; own JavaScript/TypeScript rule pack with rule tests; lockfile
  delta analysis; delta against the base branch with stable fingerprints; configuration read
  from the base commit (fail-closed); detection-only policy.
- Reporting: a single sticky pull request comment, job summary and a schema-validated
  `remediation-run.json` artifact; secrets are always redacted.
- Reusable workflow with `analyze` and `publish` jobs and least-privilege permissions, with a
  workflow security test, integration fixtures and an acceptance repository workflow.
- Project bootstrap: TypeScript (strict) skeleton of the fifteen engine modules with
  enforced module boundaries, a no-op JavaScript action (`runs.using: node24`) that
  dispatches the six pipeline modes, and version 1 JSON schemas for the configuration and
  the inter-job artifacts.
- Continuous integration: lint, typecheck, tests, secret scan, dependency vulnerability
  scan, license check, Conventional Commits, DCO and author-privacy checks.
- Architecture decision records ADR-001 to ADR-014 (Spanish) under `docs/adr/`.
