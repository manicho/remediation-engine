# Remediation Engine

**Detect, fix, verify and propose: automated security remediation for GitHub pull requests.**

[![CI](https://github.com/manicho/remediation-engine/actions/workflows/ci.yml/badge.svg)](https://github.com/manicho/remediation-engine/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Status: pre-release](https://img.shields.io/badge/status-pre--release-orange.svg)

> [!WARNING]
> **Pre-release.** Detection, delta computation and reporting work end to end. Automatic
> remediation (the second pull request) is not implemented yet. Do not rely on it for
> production repositories. The design and roadmap live in
> [`docs/MVP-IMPLEMENTATION.md`](docs/MVP-IMPLEMENTATION.md) (Spanish).

Remediation Engine runs on the pull requests of a JavaScript/TypeScript (npm) project. It finds
the vulnerabilities **introduced by the pull request**, fixes the ones it can fix safely,
verifies every fix with reproducible checks, and opens a **second pull request** with the
verified fixes and a traceable report. It never merges anything: a person always decides.

## Features

- **Delta-only.** Only findings introduced by the pull request are remediated; pre-existing
  debt is reported separately and left alone.
- **Evidence before claims.** Every published fix has passed static verification (patch
  integrity, scope, syntax, lockfile resolution, finding gone, no new findings). Build,
  typecheck and tests run when available. The report is generated only from verification
  records.
- **Deterministic where possible.** Dependency fixes are computed with npm, with no language
  model involved. A model is used only for a narrow, allow-listed SQL injection pattern, and
  its output is accepted only if it passes the same verifiers.
- **Explicit abstention.** When the engine will not fix something, it says why, using stable
  codes such as `ABSTAIN_MAJOR_UPGRADE`.
- **No servers.** It runs entirely on GitHub Actions runners of the analyzed repository.

## What it covers

| Category                           | Detection | Automatic remediation                                      |
| ---------------------------------- | :-------: | ---------------------------------------------------------- |
| Vulnerable direct dependencies     |    Yes    | Conditional (patch updates; minor only when tests pass)    |
| Vulnerable transitive dependencies |    Yes    | Lockfile update within already-declared ranges only        |
| SQL injection (`pg`, `mysql2`)     |    Yes    | Concatenation or template literal to a parameterized query |
| Cross-site scripting (XSS)         |    Yes    | No (report only)                                           |
| Command injection                  |    Yes    | No (report only)                                           |
| Path traversal                     |    Yes    | No (report only)                                           |
| Exposed secrets                    |    Yes    | Never; values are masked and rotation is recommended       |

The engine detects, computes the delta against the base branch and reports: a single sticky
pull request comment, the job summary and a schema-validated `remediation-run.json` artifact.
Vulnerable dependencies are remediated for patch updates (and transitive updates within the
declared ranges) in a second pull request; minor updates, SQL injection fixes and dynamic
verification are not active yet. Pull requests from forks and from
dependency-update bots receive detection and a report only (forks: job summary only).

## How it works

The engine ships as a reusable workflow that runs one bundled JavaScript action in several
modes, split into jobs by trust level:

| Job              | Purpose                                             | Runs PR code | Secrets / write access |
| ---------------- | --------------------------------------------------- | :----------: | ---------------------- |
| `analyze`        | Detect findings and compute the delta               |      No      | None                   |
| `propose`        | Ask the model for a bounded SQL injection proposal  |      No      | Model API key only     |
| `verify-static`  | Build candidate patches and run static verification |      No      | None                   |
| `verify-dynamic` | Install, build, typecheck and test the patched code |   **Yes**    | None                   |
| `publish`        | Create the remediation branch, PR and report        |      No      | Write token only       |

The job that executes pull-request code never holds secrets or write permissions. `analyze`,
`verify-static`, `publish` and `cleanup` (when a pull request closes) are active in this
pre-release; `propose` and `verify-dynamic` are planned.

## Usage

Add a workflow to the repository you want to analyze:

```yaml
# .github/workflows/remediation-engine.yml
name: Remediation Engine
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review, closed]
permissions:
  contents: write
  pull-requests: write
jobs:
  remediation-engine:
    uses: manicho/remediation-engine/.github/workflows/remediation.yml@<release-sha>
```

Behavior is tuned with an optional `.github/remediation-engine.yml`, always read from the
base branch so a pull request cannot loosen the rules that evaluate it. The JSON Schema of
that file is in [`schemas/config.v1.schema.json`](schemas/config.v1.schema.json).

## Security model

- Configuration comes from the base branch; hard limits (no major upgrades, never remediate
  secrets, no auto-merge) cannot be configured away.
- External tools (Opengrep, OSV-Scanner, gitleaks) are pinned and verified by SHA-256 before use.
- Detected secrets are always redacted, and code regions containing a secret are never sent
  to a model.
- Data leaving GitHub is limited to the affected function (model provider), package
  coordinates (OSV.dev) and package metadata (npm registry).

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Documentation

Technical documentation is written in Spanish.

- [Implementation specification](docs/MVP-IMPLEMENTATION.md)
- [Architecture decision records](docs/adr/)

## Development

```sh
npm ci
npm run lint && npm run typecheck && npm test
npm run build   # bundles the action into dist/ (committed)
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for conventions: Conventional Commits, DCO sign-off
and module boundaries.

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for notes on external tools.
