# Security Policy

Remediation Engine is a security tool that runs on pull requests of other projects, so we
treat reports about it seriously.

## Supported versions

| Version | Supported |
| ------- | :-------: |
| 1.x     |    Yes    |

Security fixes are published as a new 1.x release. The tag `v1` follows the latest one; a workflow
pinned to a commit SHA has to be updated.

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

Report privately through GitHub:
[Report a vulnerability](https://github.com/manicho/remediation-engine/security/advisories/new).

Please include:

- a description of the issue and its impact;
- steps to reproduce, or a proof of concept;
- the affected commit or version.

You can expect an acknowledgement within a few days. We will keep you informed while we
investigate, agree on a disclosure timeline with you, and credit you in the advisory if
you wish.

## Scope

In scope:

- the engine's source code, bundled action and reusable workflows;
- the trust model between jobs (jobs that execute pull-request code must never have
  secrets or write tokens);
- exposure of secrets or personal data in logs, artifacts, reports or commits;
- the integrity checks on external tools and generated patches.

Out of scope: vulnerabilities in third-party tools themselves (report those upstream),
and findings that require an attacker who already has write access and control of the
adopter's workflow configuration.

## Handling secrets

Never include real credentials in reports, issues or pull requests. If you find a leaked
credential in this repository, report it privately so it can be rotated.
