# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.6.1] - 2027-01-02

### Fixed

- SQL queries that end with a semicolon can now be fixed. The engine took that semicolon for a second
  statement and only reported the query.

## [1.6.0] - 2026-12-28

### Added

- Build, typecheck and tests now run in every npm project that has fixes, not only in the one at the
  repository root. Projects in other folders can thus get minor upgrades when their tests pass.
  They use their own `package.json` scripts; `verification.buildCommand` and
  `verification.testCommand` still apply to the root only.
- The Node.js version is also taken from the project that has the fixes, not only from the root.

### Changed

- A regression discards only the fixes of the project where it happens.
- `verification.timeoutMinutes` is shared among the projects that have fixes.
- The report shows the results of each project when there are several, or when the only one is not
  at the root.
- In the `dynamic-results` artifact, the checks are now in a `projects` list.

## [1.5.0] - 2026-12-28

### Added

- When a vulnerable transitive dependency cannot be updated by itself, the engine now updates the
  direct dependency that brings it along, under the same rules as any other upgrade: no major steps,
  minor ones only when build and tests pass, and the minimum release age. If that update breaks the
  build, the typecheck or the tests, only it is discarded, and the other fixes are checked without it.

## [1.4.2] - 2026-12-27

### Fixed

- An update no longer counts as adding a vulnerability when it only moves another copy of a package
  to a version with an advisory that copy already had.
- When the minimal clean version of a dependency brings a new vulnerability along, the engine tries
  once more with the newest version of the same kind of step, instead of discarding the fix.
- A build, typecheck or test run that fails with the fixes and passes without them is repeated once
  before the fixes are blamed. If it passes, the report says so (`PASSED_ON_RETRY`).
- When npm moves a dependency to a higher clean version than the minimal one, the engine accepts it
  if the policy allows that step. Otherwise it gives the real reason, such as
  `ABSTAIN_MINOR_REQUIRES_TESTS`.
- An update left out because its patch is too large no longer leaves out the ones after it.
- "Re-run failed jobs" now works. The repeated jobs could not find the artifacts of the others.

## [1.4.1] - 2026-12-26

### Fixed

- Without a `typecheck` script, the typecheck is reported as not applicable when the root
  `tsconfig.json` has an empty `files` and no `include` or `extends`. It used to fail with and
  without the fixes or, with `references`, to pass without checking anything.

## [1.4.0] - 2026-12-26

### Added

- The typecheck now runs the project's own `typecheck` script when `package.json` has one, instead of
  `tsc --noEmit`, which always fails when the root `tsconfig.json` lists no files. As with build and
  tests, a fix that breaks a script that passed before is discarded.
- `min-release-age` in the project's `.npmrc` is respected when it asks for more days than
  `dependencies.minReleaseAgeDays`. It can never lower that setting, because a pull request can
  change the file. `min-release-age-exclude` has no effect: those packages wait too.

## [1.3.2] - 2026-12-25

### Fixed

- `remediation-fix-states.json` no longer says `kept` when the vulnerable version of a dependency is
  back in its place and npm has moved the other copies of the package around.
- A slow test suite no longer discards correct fixes. When the tests ran out of time with the fixes
  and the original code finished them in about as long, the engine called it a regression. It now
  reports them as not run (`TIMEOUT`). A suite that the original code finishes clearly faster still
  counts as a regression.
- Updating a package often updates others it brings along. When that also fixes their
  vulnerabilities, the report now says so, instead of listing them as not remediated. The engine
  confirms it with the scan of the patched lockfile.
- Updates no longer fail when the new version needs another package published shortly after it, as
  happens with packages released together. The engine now accepts those published up to an hour
  later, never newer than `dependencies.minReleaseAgeDays` allows.
- When npm itself cannot carry out an update, the report says so (`ABSTAIN_UPDATE_FAILED`), instead
  of blaming the available versions or the declared ranges.

## [1.3.1] - 2026-12-24

### Fixed

- Remediation pull requests no longer stay open after the original one is closed. GitHub may start no
  run for a pull request closed without merging while it has a conflict, or after its base branch
  changed, so nothing cleaned up. Now the next full run on any pull request closes what was left and
  deletes its branch. It leaves alone branches with commits the engine did not make, remediation
  pull requests pointed at another branch, and pull requests closed in the last 10 minutes. It needs
  no new permission or change in your workflow.

## [1.3.0] - 2026-12-23

### Added

- `remediation-fix-states.json`: when a pull request ends, the `cleanup` job records whether each fix
  merged into it is still in place (`kept`), was undone (`reverted`) or cannot be told
  (`undetermined`, with the reason). It says `reverted` only when what the fix removed is back and
  what it put is gone. It is a separate artifact, holds no code, needs no new permission or change
  in your workflow, and calls no model. `remediation-outcome.json` does not change. So far it has
  been tested with synthetic scenarios only.

### Fixed

- The engine keeps retrying the download of its analyzers for 30 seconds, instead of 3, before the
  job fails. GitHub sometimes refuses these downloads for a short time.

## [1.2.0] - 2026-12-23

### Changed

- **The default model is now `claude-opus-5-6`** (`agent.model`), at the same price as
  `claude-opus-5-5`. In the quality set it published no wrong fix in 60 attempts at cases to
  decline; `claude-opus-5-5` published one in 30. It needs an Anthropic organization with 30-day
  data retention: with zero data retention the engine abstains from SQL injection fixes and its
  report says why. To keep the previous model, set `agent.model: claude-opus-5-5`.
- The optional routing (`agent.routing`, still off by default) now sends the `typescript` class to
  `claude-sonnet-5-6` first, instead of `literal` to `claude-sonnet-5-5`, which published a wrong
  fix in that class. If you turned routing on without setting `classes`, literal queries go back to
  the configured model.
- The model declines an SQL injection fix when the interpolated value comes from a helper that returns
  SQL text, such as an already quoted literal: binding it would break the query. This is the first
  prompt rule learned from a recorded failure (`sqli-parameterize@3.1`).

### Added

- A supervised improvement loop for maintainers: a recorded failure of a fix becomes a synthetic test
  case and one prompt rule, which is measured and proposed in a pull request that a person approves.
  It does not run in your repositories and reads nothing from them.
- When the model provider does not answer a request, the report says why: the API key was rejected,
  the Anthropic account has no credit left or has reached its spending limit, or the model needs
  30-day data retention, with the setting to change.
- Claude Opus 5.6 (`claude-opus-5-6`) and Claude Sonnet 5.6 (`claude-sonnet-5-6`) are in the price
  table and use the server-side fallbacks of the API when a request is refused.

## [1.1.0] - 2026-12-23

### Added

- Optional routing of SQL injection fixes by case class (`agent.routing`, off by default). When it
  is on, the classes listed (by default `literal`) go first to a cheaper model
  (`claude-sonnet-5-5`), and the configured model takes over once when that model is unavailable,
  refuses, gives no valid answer or proposes a change that fails a pre-check of the scope, syntax
  and parameterization checks.
- The engine classifies every SQL injection before asking a model (`helper-call`, `intermediate`,
  `comments`, `multi-query`, `typescript` or `literal`). The run record and the report show the
  class, the model of each proposal and any escalation.
- The prompt (`sqli-parameterize@3`) quotes the flagged call, so the model fixes that query and not
  a sibling one.

### Changed

- At most twice `codeRemediation.sqli.maxPerPullRequest` requests are sent to the model provider
  per pull request, retries and escalations included. With the default configuration this changes
  nothing.
- When the provider rejects the API key, no other model or finding is tried.

## [1.0.2] - 2026-12-22

### Fixed

- The engine retries the OSV query after a network error, a timeout or a temporary server error,
  instead of giving up on the fix at the first failure.

## [1.0.1] - 2026-12-21

### Added

- The run record and the report say which Node.js version ran the install, build and tests of the
  project.

### Changed

- CI runs the unit and integration tests with line coverage and fails when a critical module
  drops below 80 %.

### Fixed

- If the original pull request is closed while the fixes are being published, the pull request
  with the fixes and its branch are withdrawn instead of being left open.

### Security

- Before a function is sent to the model, the engine also runs its own check for secrets, which
  catches the random values gitleaks skips because they hold a common word.

## [1.0.0] - 2026-12-20

First stable release.

### Added

- Detection of vulnerable npm dependencies, SQL injection, cross-site scripting, command
  injection, path traversal and exposed secrets, limited to what the pull request introduces.
- A second pull request with the verified fixes, one commit each: patch upgrades of dependencies,
  minor ones when build and tests pass, transitive updates within their declared ranges, and
  parameterized queries for `pg` and `mysql2`.
- SQL injection fixes proposed by an Anthropic model (`claude-opus-5-5` by default), accepted only
  when nothing but the query call changes and the new call is equivalent to the old one.
- Static verification of every fix, and build, typecheck and tests in a job without secrets or
  write access, compared with the same checks without the fixes.
- A single comment on the original pull request, a job summary and `remediation-run.json`, with a
  stable code for everything that is not fixed, the model used and the estimated cost.
- `remediation-outcome.json`: whether the fixes were merged or closed.
- App mode: a GitHub App of the adopter opens the fixes, so that their checks run without approval.
- Configuration read from the base branch, with hard limits that cannot be turned off.

### Security

- Jobs separated by trust: the one that runs code of the pull request has no secrets and cannot
  write, and the patches to publish are pinned by SHA-256 before that code runs.
- A pull request cannot make the trusted jobs run its code through `.npmrc` or git dependencies,
  nor silence its own findings with comments or ignore files.
- External tools pinned and verified by SHA-256, and a provenance attestation for the bundle.

[Unreleased]: https://github.com/manicho/remediation-engine/compare/v1.3.0...HEAD
[1.3.0]: https://github.com/manicho/remediation-engine/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/manicho/remediation-engine/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/manicho/remediation-engine/compare/v1.0.2...v1.1.0
[1.0.2]: https://github.com/manicho/remediation-engine/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/manicho/remediation-engine/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/manicho/remediation-engine/releases/tag/v1.0.0
