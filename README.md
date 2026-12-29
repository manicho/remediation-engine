# Remediation Engine

**Detect, fix, verify and propose: automated security remediation for GitHub pull requests.**

[![CI](https://github.com/manicho/remediation-engine/actions/workflows/ci.yml/badge.svg)](https://github.com/manicho/remediation-engine/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/manicho/remediation-engine)](https://github.com/manicho/remediation-engine/releases)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Remediation Engine runs on the pull requests of a JavaScript/TypeScript (npm) project. It finds
the vulnerabilities **introduced by the pull request**, fixes the ones it can fix safely,
verifies every fix with reproducible checks, and opens a **second pull request** with the
verified fixes and a traceable report. It never merges anything: a person always decides.

- **Only what the pull request adds.** Earlier debt is counted, not touched.
- **Verified or not published.** A fix that fails a mandatory check is discarded, and the report
  says so.
- **Deterministic where possible.** npm computes the dependency fixes. A model is used only for
  one kind of SQL injection, and its answer has to pass the same checks.
- **Explicit abstention.** What is not fixed is reported with a stable code, such as
  `ABSTAIN_MAJOR_UPGRADE`.
- **No servers.** It runs on the GitHub Actions runners of your repository.

## What it covers

| Category                           | Detection | Automatic fix                                                                              |
| ---------------------------------- | :-------: | ------------------------------------------------------------------------------------------ |
| Vulnerable direct dependencies     |    Yes    | Patch upgrades; minor ones only when build and tests pass                                  |
| Vulnerable transitive dependencies |    Yes    | Update within the declared ranges, or an upgrade of the direct dependency that brings them |
| SQL injection (`pg`, `mysql2`)     |    Yes    | Concatenation or template literal to a parameterized query                                 |
| Cross-site scripting (XSS)         |    Yes    | No (report only)                                                                           |
| Command injection                  |    Yes    | No (report only)                                                                           |
| Path traversal                     |    Yes    | No (report only)                                                                           |
| Exposed secrets                    |    Yes    | Never; values are masked and rotation is recommended                                       |

Pull requests from forks and from dependency-update bots get detection and a report only.

## Quickstart

You need a GitHub.com repository with one or more npm projects (`package-lock.json` version 2 or 3),
in any folder, and, for SQL injection fixes, an [Anthropic API key](https://platform.claude.com/).

1. In **Settings → Actions → General → Workflow permissions**, turn on _Allow GitHub Actions to
   create and approve pull requests_.

2. Optional, for SQL injection fixes: store the API key as a repository secret. The command asks
   for the value without showing it.

   ```sh
   gh secret set ANTHROPIC_API_KEY
   ```

3. Add this workflow to the default branch. Replace `<release-sha>` with the full commit SHA of the
   [latest release](https://github.com/manicho/remediation-engine/releases/latest).

   ```yaml
   # .github/workflows/remediation-engine.yml
   name: Remediation Engine
   on:
     pull_request:
       types: [opened, synchronize, reopened, ready_for_review, closed]
   permissions:
     contents: write
     pull-requests: write
   concurrency:
     group: remediation-engine-${{ github.event.pull_request.number }}-${{ github.event.action == 'closed' && 'cleanup' || 'run' }}
     cancel-in-progress: true
   jobs:
     remediation-engine:
       uses: manicho/remediation-engine/.github/workflows/remediation.yml@<release-sha>
       secrets:
         anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
   ```

4. Try it: open a pull request that adds this file.

   ```js
   // src/users.js
   const { Pool } = require('pg');
   const pool = new Pool();

   async function findUser(email) {
     const result = await pool.query(`SELECT id, name FROM users WHERE email = '${email}'`);
     return result.rows[0];
   }

   module.exports = { findUser };
   ```

The engine comments on the pull request and opens a second one, against your branch, with the
parameterized query. Without an API key, the comment reports the injection with
`ABSTAIN_PROVIDER_NOT_CONFIGURED`.

GitHub holds the checks of a pull request opened with the workflow token until somebody approves
them. To avoid it, open the fixes as a GitHub App of your own: see
[App mode](docs/instalacion.md#modo-app).

## How it works

A reusable workflow runs one bundled JavaScript action in jobs separated by trust:

| Job              | Purpose                                             | Runs PR code | Secrets / write access |
| ---------------- | --------------------------------------------------- | :----------: | ---------------------- |
| `analyze`        | Detect findings and compare with the base branch    |      No      | None                   |
| `propose`        | Ask the model for a bounded SQL injection fix       |      No      | Model API key only     |
| `verify-static`  | Build the patches and run static verification       |      No      | None                   |
| `verify-dynamic` | Install, build, typecheck and test the patched code |   **Yes**    | None                   |
| `publish`        | Open the pull request with the fixes and report     |      No      | Write token only       |
| `cleanup`        | Close that pull request when the original one ends  |      No      | Write token only       |

The job that runs code of the pull request holds no secret and cannot write. The patches that get
published are checked against digests recorded before that code ran.

## What to expect from the fixes

- **Dependencies.** The smallest version that resolves every known advisory, published at least
  three days ago. Never a major upgrade.
- **SQL injection.** Only the query call changes: same SQL with placeholders, same values in the
  same order. Table and column names, values already escaped and queries built elsewhere are left
  alone.
- **The engine does not run the fixed query against a database**, and it cannot tell whether a value
  is data or a fragment of SQL: that judgement is the model's. Review every pull request.

## Configuration

Every setting has a safe default. To change one, add `.github/remediation-engine.yml` to the
default branch; a pull request cannot change the rules that evaluate it.

```yaml
version: 1
dependencies:
  minSeverity: high
codeRemediation:
  sqli:
    enabled: false
```

Routing by case class is off by default. When you turn it on, some queries go first to a cheaper
model, and the configured model takes over when that model's answer fails a pre-check:

```yaml
version: 1
agent:
  routing:
    enabled: true # TypeScript queries go to claude-sonnet-5-6 first
```

The default model, `claude-opus-5-6`, needs an Anthropic organization with 30-day data retention. With
zero data retention, set `agent.model: claude-opus-5-5`.

The label `remediation-engine:skip` makes the engine ignore a pull request.

## Costs

Runs without fixes measured about 2 Actions minutes, and 4 to 5 with fixes, in small projects; your
install, build and tests add to that. With the default model, `claude-opus-5-6`, most SQL injection
fixes measured about USD 0.008, and up to 0.10 in a very long function, billed to your API account.
At most five are requested per pull request, and each report shows its cost.

## Security

- The API key is only in `propose`, which never checks out the pull request. Only the function with
  the injection and the imports of its file are sent, and never if they hold a secret.
- External tools (Opengrep, OSV-Scanner, gitleaks) are pinned and verified by SHA-256.
- The bundle of each release carries a provenance attestation:

  ```sh
  gh attestation verify dist/index.js --repo manicho/remediation-engine
  ```

Anyone who can push to your repository can read its Actions secrets. Use a dedicated API key with a
spending limit. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Documentation

Technical documentation is written in Spanish.

- [Installation and App mode](docs/instalacion.md)
- [Configuration and operation](docs/configuracion.md)
- [Security and privacy](docs/seguridad.md)
- [Costs](docs/costes.md)
- [Limitations](docs/limitaciones.md)
- [Specification](docs/MVP-IMPLEMENTATION.md), [decision records](docs/adr/) and
  [model comparison](docs/comparativa-modelos-sqli.md)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for notes on external tools.
