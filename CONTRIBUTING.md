# Contributing

QueryDeck is an MIT-licensed project. Contributions are welcome, especially driver
adapters, UI polish, and security review.

## Development setup

Requirements:

- Go 1.27+
- Node.js 24+ (npm)
- golangci-lint v2 (`make check`, `make lint`)
- Docker (only for driver integration tests)

```sh
make dev            # Go API :8080 + Vite :5173 (API proxy)
make test           # Go unit + API tests, no external services
make test-web       # frontend unit tests
make check          # TypeScript typecheck, ESLint, frontend tests, Go tests/vet, golangci-lint
```

The production frontend build in `web/dist/` is committed because it is embedded with
`go:embed`. After changing anything under `web/src`, run `make build-web` and commit the
updated `web/dist` with the source change. CI fails when the committed build is stale.
This also lets `go test ./...` and `go build` work without Node.js.

The first browser visit uses the one-time setup page. Regular accounts can register from
the sign-in page; the first visitor to a fresh instance claims the administrator role, so
complete setup before exposing the port.

## Tests

- `make test` starts a temporary SQLite database and exercises authentication, CSRF,
  connection visibility, grants, secret redaction, sessions, history, and audit.
- `make test-web` exercises the SQL formatter (strings, comments, dollar-quoted bodies),
  browse query building and clause scanning, typed cell conversion, and row-edit helpers.
- `make test-integration` starts seven real Docker databases and runs driver queries,
  including primary-key row updates. It uses high ports; stop conflicting local
  containers first.
- `make test-integration-milvus` starts a local Milvus standalone with etcd and runs the
  opt-in Milvus integration test. It is not part of CI; run it when changing the Milvus
  driver.
- Playwright tests need a running instance and the `QD_E2E_*` variables documented in the
  README. The demo screenshot test additionally needs a seeded Postgres connection.

Do not weaken a test to make a change pass. If behavior is intentionally changing, explain
the security and product consequences in the pull request.

## Dependencies

Dependabot version-update pull requests are intentionally disabled while the project is
stabilizing. Refresh dependencies locally so the embedded frontend build and integration
tests are updated in the same change. Dependabot security alerts remain enabled in the
repository settings.

Before a release:

```sh
cd web && npm outdated
go list -m -u all
```

After changing a runtime frontend dependency, rebuild the committed assets with
`make build-web`; then run `make check` and `make test-integration`. Do not merge a
dependency change that leaves `web/dist` stale.

## Style

- Go: `gofmt` (tabs). Keep packages small and explicit; avoid reflection and speculative
  abstractions.
- TypeScript/CSS: 2-space indentation. The frontend is strict TypeScript; run
  `npm run typecheck`, `npm run lint`, and `npm test`.
- UI copy: active voice, specific labels, no decorative empty controls. All interactive
  elements need keyboard and focus behavior.
- Data sources: preserve native semantics. See [docs/drivers.md](docs/drivers.md).
- Dependencies: prefer the standard library and the existing stack. For HTTP-shaped data
  sources, prefer the shared console client over adding an SDK.

### Naming

- **Connection** is a configured endpoint. **Source** is its type (MySQL, PostgreSQL,
  Redis, …). **Structure** is the table/view metadata view and API concept; use that term
  instead of reintroducing `Object` for it.
- Go: standard Go naming with `SQL`, `JSON`, and `HTTP` initialisms. Every internal
  package has a package comment. Files use snake_case.
- TypeScript: kebab-case file names, PascalCase components and types, and uppercase
  acronyms in identifiers (`SQLContext`, `JSONView`).
- API: JSON fields use camelCase and error codes use snake_case. Audit actions use
  `<resource>.<past_tense>` (for example `connection.grant_added`). Frontend read methods
  use `list*` or `get*`; mutations use an explicit verb.
- SQLite: tables and columns use snake_case. Indexes use `idx_<table>_<columns>`.
- Configuration: environment variables use the `QUERYDECK_` prefix.

## Security-sensitive changes

Read [docs/architecture.md](docs/architecture.md) first. Every new endpoint that touches a
connection must use the existing authorization helper, return 404 for inaccessible
resources, and avoid credential material in responses and logs. Redaction is a backstop,
not a substitute for not emitting secrets.

Report vulnerabilities privately to the repository owner rather than opening a public
issue with exploit details.

## Releases

The version comes from the Git tag. Do not edit a version string in the source tree.

Stable releases use `vX.Y.Z`; prereleases use `vX.Y.Z-alpha.N`, `vX.Y.Z-beta.N`, or
`vX.Y.Z-rc.N`. Prereleases are published as GitHub prereleases, do not move the `latest`
container tag, and leave the Homebrew formula unchanged. Package versions follow each
format's convention: `0.1.2-0.alpha.1` for RPM and `0.1.2~alpha.1` for DEB, so an upgrade
to `0.1.2` replaces them. GitHub drops `~` from release asset names, so the DEB file is
published as `querydeck_0.1.2.alpha.1-1_amd64.deb` while its package version stays
`0.1.2~alpha.1-1`.

1. Run `make check`.
2. Optionally build the exact artifacts with `make packages VERSION=X.Y.Z` (add the
   prerelease suffix when applicable) and inspect `dist/`.
3. Commit the release changes, create an annotated tag `vX.Y.Z`, and push the commit and
   tag.

Pushing the tag runs `.github/workflows/release.yml`. It re-runs the tests, builds the
Linux and macOS archives, RPM and DEB packages, and `SHA256SUMS`, publishes a GitHub
release, pushes a multi-architecture image to `ghcr.io/bunnyzr/querydeck`, and commits the
new version and macOS checksums to `Formula/querydeck.rb` on `main`.

The release build is reproducible: it uses `-trimpath`, `-buildvcs=false`, fixed archive
timestamps, and `CGO_ENABLED=0`. The Formula update therefore records the checksums of the
artifacts attached to the release.

The workflow needs write access to the repository contents to update the formula. If
`main` is protected, allow the release workflow to push the formula commit or merge the
generated change manually. Tags are immutable once published: the Go module proxy caches
tag contents, so create the tag after the final commit and do not move it.

## Pull requests

- Keep changes focused; include tests for behavior changes.
- Include screenshots or a short recording for visible UI changes.
- Update docs when configuration, API behavior, drivers, or deployment changes.
- By contributing, you agree that your contribution is licensed under the project's MIT
  License.
