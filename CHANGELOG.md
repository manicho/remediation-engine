# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Project bootstrap: TypeScript (strict) skeleton of the fifteen engine modules with
  enforced module boundaries, a no-op JavaScript action (`runs.using: node24`) that
  dispatches the six pipeline modes, and version 1 JSON schemas for the configuration and
  the inter-job artifacts.
- Continuous integration: lint, typecheck, tests, secret scan, dependency vulnerability
  scan, license check, Conventional Commits, DCO and author-privacy checks.
- Architecture decision records ADR-001 to ADR-014 (Spanish) under `docs/adr/`.
