# Remediation Engine

**Detect, fix, verify and propose: automated security remediation for GitHub pull requests.**

[![CI](https://github.com/manicho/remediation-engine/actions/workflows/ci.yml/badge.svg)](https://github.com/manicho/remediation-engine/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Status: pre-release](https://img.shields.io/badge/status-pre--release-orange.svg)

> [!WARNING]
> **Pre-release.** Detection, reporting, dependency remediation and SQL injection fixes work
> end to end. Do not rely on it for production repositories. The design and roadmap live in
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
  typecheck and tests run when the project has them. The report is generated only from verification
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
Vulnerable dependencies and supported SQL injections are fixed in a second pull request. Pull
requests from forks and from dependency-update bots receive detection and a report
only (forks: job summary only).

### Verification of dependency fixes

The fixes are built and tested together with the Node.js version the project declares:

- `npm ci` and the build script, `tsc --noEmit` when there is a `tsconfig.json`, and `npm test`
  (`verification.buildCommand` and `verification.testCommand` override them).
- A check that fails is run again without the fixes. A regression discards every fix; a check
  that already failed is reported as such.
- Minor upgrades are published only when install, build and tests pass. Patch upgrades may be
  published with checks reported as `Not Run`, for example in a project without tests.
- Only an npm project at the repository root is built and tested, within
  `verification.timeoutMinutes` (default 15, maximum 30).

### SQL injection fixes

A fix needs an Anthropic API key (see [Usage](#usage)). Without one the finding is reported with
`ABSTAIN_PROVIDER_NOT_CONFIGURED`.

- Supported: `query` or `execute` calls of `pg` and `mysql2` whose query is a template literal or
  a concatenation written in the call, with values in comparison, assignment or `LIKE` positions.
  Table and column names, multiple statements, statements that take no parameters (`SET`, DDL),
  values already escaped for SQL and queries built elsewhere are not fixed.
- The model receives only the enclosing function and the file's imports. A function that contains
  a detected secret is never sent.
- A proposal is accepted only if nothing but the query call changes and the new call is
  equivalent to the old one: same SQL with placeholders, same values in order.
- In `query()` of `mysql2` each value is passed as `String(value)`, because versions below 3.17
  expand an object into SQL. An unquoted boolean or `null` therefore changes meaning.
- The engine does not run the fixed query against a database. Review the pull request.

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

The job that executes pull-request code never holds secrets or write permissions, and nothing
it produces is applied to the repository: the publishing job checks the patches against digests
recorded before that code ran. ## Usage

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
    secrets:
      anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }} # optional: SQL injection fixes
```

Behavior is tuned with an optional `.github/remediation-engine.yml`, always read from the
base branch so a pull request cannot loosen the rules that evaluate it. The JSON Schema of
that file is in [`schemas/config.v1.schema.json`](schemas/config.v1.schema.json).

The default model is `claude-opus-5-5`; `agent.model` changes it, and
`codeRemediation.sqli.enabled: false` turns SQL injection fixes off. Model calls are billed to
your API account, and each report shows the tokens used and their estimated cost. The checks
cannot tell whether an interpolated value is data or SQL text; that judgement is the model's,
and in the project's measurements smaller models got it wrong more often than the default.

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
- [Model comparison for SQL injection fixes](docs/comparativa-modelos-sqli.md)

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
