# Contributing to Remediation Engine

Thanks for your interest in contributing. The scope and design are described in [`docs/MVP-IMPLEMENTATION.md`](docs/MVP-IMPLEMENTATION.md) and the
decisions in [`docs/adr/`](docs/adr/). Technical documentation under `docs/` is written in
Spanish; code, comments, the README and community files are in English.

## Development setup

Requirements: Node.js 24 (see `.nvmrc`) and npm.

```sh
npm ci
npm run lint        # ESLint, including module-boundary rules
npm run typecheck   # tsc --noEmit
npm test            # Vitest
npm run build       # bundles the action into dist/
```

`npm run test:coverage` runs the unit and integration tests together (the integration tests
download the pinned analyzers) and fails when a critical module (`domain`, `policy`,
`verification`, `delta`, `config`) drops below 80 % line coverage, as CI does.

### Database tests

`npm run test:db` runs the fixed queries against real PostgreSQL and MySQL servers, given in
`RE_PG_URL` and `RE_MYSQL_URL`; without them its tests are skipped. The tests drop and create tables,
so never point them at a database you use. With Podman or Docker,

```sh
npm run test:db:local
```

starts throwaway containers of the images CI uses, on free ports of `127.0.0.1`, runs every test
(`RE_REQUIRE_DB=1`, so nothing is skipped) and removes the containers. On macOS, Podman needs a
running virtual machine; one of its own keeps the containers apart from other projects:

```sh
podman machine init --cpus 4 --memory 2048 --disk-size 20 remediation-engine
podman machine start remediation-engine   # only one machine can run at a time
RE_CONTAINER_CONNECTION=remediation-engine npm run test:db:local
podman machine stop remediation-engine
```

`dist/` is committed. If you change anything under `src/`, run `npm run build` and commit
the result; CI fails when `dist/` is out of date.

### Improvement loop

Maintainers can turn a recorded failure of an SQL injection fix into a test case and a prompt rule
with the `Improvement loop` workflow of the acceptance repository. It opens a pull request here only
when no case class gets worse, and a person reviews it like any other. After merging it, record the
new results in `test/quality/baselines.json`. The design and its limits are in
[ADR-040](docs/adr/ADR-040-bucle-de-mejora-supervisada.md).

## Architecture rules

The code is a modular monolith. Each folder in `src/` is a module whose only public surface
is its `index.ts`. Cross-module imports must go through that file and respect the allowed
dependency graph (`eslint.config.js`). Relative imports use an explicit `.ts` extension.

## Commits and pull requests

- **Conventional Commits** for every commit message and for the pull request title, e.g.
  `feat(analyzers): add gitleaks adapter` or `fix(config): reject unknown keys`.
- **Developer Certificate of Origin (DCO):** every commit must carry a `Signed-off-by`
  trailer. Use `git commit -s`. By signing off you certify the statements of the
  [DCO](https://developercertificate.org/). There is no CLA.
- **Privacy:** use your GitHub _noreply_ address as author and in `Signed-off-by`
  (`<id>+<username>@users.noreply.github.com`). CI rejects any other address. Enable
  _Keep my email addresses private_ and _Block command line pushes that expose my email_
  in your GitHub settings.
- Keep pull requests focused, add or update tests, and make sure CI is green.

## Secrets

Never commit secrets, tokens, keys or `.env*` files. CI runs gitleaks and GitHub push
protection is enabled. If you commit a secret by mistake, rotate it immediately and tell
the maintainers privately (see [`SECURITY.md`](SECURITY.md)).

## Code of conduct

Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

By contributing you agree that your contributions are licensed under the
[Apache License 2.0](LICENSE).
