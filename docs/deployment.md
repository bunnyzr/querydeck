# Deployment without Docker

QueryDeck is a single Go binary with the React UI embedded. The target machine only needs
the binary, a writable data directory, and network access to the databases it will query.

Docker is used in this repository only for the optional image and the integration-test
databases.

## Requirements

- A 64-bit Linux host (amd64 or arm64) or macOS 13 or newer. Windows binaries can be
  produced with the same Go cross-compilation step if needed.
- `ca-certificates` if you connect to databases or HTTP APIs over TLS.
- Network access from the host to the database endpoints.
- A directory for the SQLite database and encryption key. Do not put it on a network
  filesystem shared by multiple running instances.

The release binary is built with `CGO_ENABLED=0` and does not depend on glibc.

## Build the binary

On a machine with Go 1.27+ and Node.js 24+:

```sh
make release
```

The binary version comes from `git describe`, so a build from a tagged commit records that
tag. Packages require an explicit `MAJOR.MINOR.PATCH` version, with an optional
`-alpha.N`, `-beta.N`, or `-rc.N` suffix:

```sh
make packages VERSION=0.1.2
make packages VERSION=0.1.2-alpha.1
```

This builds the frontend once and writes Linux and macOS binaries plus `.tar.gz` archives:

```text
dist/querydeck-linux-amd64
dist/querydeck-linux-arm64
dist/querydeck-darwin-amd64
dist/querydeck-darwin-arm64
dist/querydeck_<version>_linux_amd64.tar.gz
dist/querydeck_<version>_linux_arm64.tar.gz
dist/querydeck_<version>_darwin_amd64.tar.gz
dist/querydeck_<version>_darwin_arm64.tar.gz
dist/SHA256SUMS
```

Each archive contains the `querydeck` binary, the license, `querydeck.service`,
`querydeck.toml.example`, and `querydeck.env.example`. Use `make build` instead to produce a
host-architecture binary in `bin/querydeck`. Copy the appropriate binary to the target with
`scp` or your normal artifact pipeline.

`make build` is also static by default. If database hostnames in your environment depend on
the system resolver, for example NSS modules such as SSSD/LDAP, mDNS, or macOS scoped DNS,
build a host binary with cgo enabled on the target platform:

```sh
make build CGO_ENABLED=1
```

This requires a C compiler and the platform's libc headers. The resulting binary links
dynamically against the host C library, so it is not a replacement for the static release
artifacts. In a cgo build, Go uses the system resolver for NSS configurations it does not
handle itself; set `GODEBUG=netdns=cgo` to force libc resolution (available only when the
binary was built with cgo). The Docker image and release packages remain `CGO_ENABLED=0`.

If the build machine has Docker but not Go/Node, build the optional image and extract the
binary instead:

```sh
docker build -t querydeck:local .
docker create --name qd-extract querydeck:local
docker cp qd-extract:/usr/local/bin/querydeck dist/querydeck-linux-$(uname -m)
docker rm qd-extract
```

If the build host cannot reach `proxy.golang.org`, pass a reachable Go module proxy through
the build argument:

```sh
docker build --build-arg GOPROXY=https://goproxy.cn,direct -t querydeck:local .
```

## Release automation

Pushing a `vX.Y.Z` tag runs `.github/workflows/release.yml`. The workflow re-runs the tests,
builds the archives and packages, publishes the GitHub release with `SHA256SUMS`, pushes a
multi-architecture `linux/amd64` and `linux/arm64` image to
`ghcr.io/bunnyzr/querydeck`, and commits the new version and macOS checksums to
`Formula/querydeck.rb` on `main`.

Pull the published image with:

```sh
docker pull ghcr.io/bunnyzr/querydeck:<version>
```

Use the same environment variables and `/data` volume as the Compose service, and keep
`QUERYDECK_SECRET_KEY` stable across restarts.

## Install as a systemd service

Create a dedicated system user and directories:

```sh
sudo useradd --system --home /var/lib/querydeck --shell /usr/sbin/nologin querydeck
sudo install -d -m 0700 -o querydeck -g querydeck /var/lib/querydeck
sudo install -m 0755 dist/querydeck-linux-amd64 /usr/bin/querydeck
sudo install -d -m 0755 /etc/querydeck
sudo install -m 0644 deploy/querydeck.service /etc/systemd/system/querydeck.service
sudo install -m 0644 deploy/querydeck.toml.example /etc/querydeck/config.toml
sudo install -m 0600 deploy/querydeck.env.example /etc/querydeck/querydeck.env
sudo systemctl daemon-reload
sudo systemctl enable --now querydeck
sudo systemctl status querydeck
```

Logs go to the journal:

```sh
journalctl -u querydeck -f
```

Every API request produces one `info` line with a request id, status, duration, and the
authenticated user. The default `info` level records those request notices, startup,
warnings, and errors; failed sign-ins and rate limits are logged at `warn` without
credentials. Set `log.level = "debug"` in `/etc/querydeck/config.toml` for development
detail. Request ids are also stored in query history and audit events, so an action can be
joined back to the journal. Process logs follow the host's journal configuration; enable
persistent journal storage if you need them across reboots. See
[logging.md](logging.md) for fields and retention.

The first visit to <http://127.0.0.1:8080> (from the host itself, or through your proxy)
shows the one-time setup page. Create the administrator before exposing the instance:
the first account is a passwordless administrator until one is set in Settings. After
setup, anyone who can reach the instance can register a regular account and create
connections, so use a trusted network or an authenticating reverse proxy.
If the host has no browser, tunnel the port:

```sh
ssh -L 8080:127.0.0.1:8080 user@your-server
```

Then open <http://127.0.0.1:8080> locally.

## macOS

Use the `darwin` release archive matching the machine (`arm64` for Apple silicon,
`amd64` for Intel), or run `make build` for a host binary. macOS 13 or newer is required.

For a managed install, use Homebrew:

```sh
brew tap bunnyzr/querydeck https://github.com/bunnyzr/querydeck
brew install querydeck
brew services start querydeck
```

If Homebrew asks you to trust the tap, run `brew trust bunnyzr/querydeck` once.

Homebrew stores the database and encryption key in `$(brew --prefix)/var/querydeck` and
logs in `$(brew --prefix)/var/log/querydeck.log`. `brew services start` registers a
launchd job for the current user, so QueryDeck starts at login. Stop it with
`brew services stop querydeck` and upgrade it with `brew upgrade querydeck`. The launchd
job appends to that log file; rotate or truncate it with your usual log rotation tooling.

The first launch uses the same one-time setup page as the Linux service, and the server
binds to `127.0.0.1:8080` by default, so the reverse-proxy guidance above applies
unchanged. Without Homebrew, run the binary under your own process supervisor:

```sh
mkdir -p "$HOME/Library/Application Support/querydeck"
./querydeck --data-dir "$HOME/Library/Application Support/querydeck"
```

## RPM and DEB packages

`make packages VERSION=X.Y.Z` on a build machine with Go and Node.js produces RPM and DEB
packages for amd64/x86_64 and arm64/aarch64 in `dist/`. `make rpm` or `make deb` builds one
format. The version must be a clean `MAJOR.MINOR.PATCH` value, optionally with an
`-alpha.N`, `-beta.N`, or `-rc.N` suffix; Git snapshot suffixes are rejected. A prerelease
becomes `0.1.2-0.alpha.1` in the RPM release field and `0.1.2~alpha.1` in the DEB version,
so the final `0.1.2` package supersedes it.

RPM (RHEL, CentOS, Rocky Linux, AlmaLinux):

```sh
sudo rpm -ivh querydeck-<version>-<release>.x86_64.rpm
sudo systemctl enable --now querydeck
```

The RPM release is `1` for a stable version and `0.<prerelease>` for a prerelease, for
example `querydeck-0.1.2-0.alpha.1.x86_64.rpm`.

DEB (Debian, Ubuntu):

```sh
sudo dpkg -i querydeck_<version>-1_amd64.deb
sudo apt-get -f install
sudo systemctl enable --now querydeck
```

For a prerelease the package version is `0.1.2~alpha.1-1`, but GitHub strips `~` from
release asset names, so the download is named `querydeck_0.1.2.alpha.1-1_amd64.deb`.

Both packages create the `querydeck` system user and install:

- `/usr/bin/querydeck`
- `/usr/lib/systemd/system/querydeck.service`
- `/etc/querydeck/config.toml` (mode `0644`; a conffile in the DEB and
  `%config(noreplace)` in the RPM)
- `/etc/querydeck/querydeck.env` (mode `0600`, optional secrets; also a conffile)
- `/var/lib/querydeck` (mode `0700`, owned by `querydeck`)

The binary is static. The packages declare only base-system packages (`systemd`,
`ca-certificates`, and `shadow-utils` or `passwd` for account creation). The service unit
uses only directives available in systemd 219, so the same package runs on CentOS/RHEL 7
as well as current distributions. It uses the same configuration and data paths as the
manual install, so the reverse-proxy guidance below applies unchanged. Upgrades preserve
the configuration files and data and restart an active service. Removing the package stops
and disables the service but keeps `/var/lib/querydeck` and the system user. Packages are
unsigned.

### Data and the encryption key

The service stores everything in `/var/lib/querydeck`:

- `querydeck.db` and its WAL files: users, sessions, connections, grants, history, audit.
- `secret.key`: generated on first start with mode `0600`, used to encrypt connection
  credentials.

With the Homebrew formula, that directory is `$(brew --prefix)/var/querydeck`; with a
manual install it is whatever you pass to `--data-dir`.

Back up the whole directory while the service is stopped, or use SQLite's online backup
tooling. Keep `secret.key` with the database; without it, stored connection credentials
cannot be decrypted. If you prefer an environment key, set `QUERYDECK_SECRET_KEY` in
`/etc/querydeck/querydeck.env` and keep that file private and stable. The main
`/etc/querydeck/config.toml` contains no secrets and is safe to leave at `0644`.

## Exposing the UI

The service binds to `127.0.0.1:8080` by default. Two supported patterns:

### Reverse proxy with HTTPS (recommended)

Keep the loopback bind and terminate TLS at Caddy, nginx, or your ingress. Example Caddy
configuration:

```caddyfile
querydeck.example.com {
	reverse_proxy 127.0.0.1:8080
}
```

Caddy forwards `Host` and `X-Forwarded-Proto`. Set:

```toml
[server]
trust_proxy = true
```

in `/etc/querydeck/config.toml`, then `sudo systemctl restart querydeck`. Only enable
proxy trust when requests cannot bypass the proxy; otherwise clients could spoof forwarded
addresses and protocol headers.

An nginx equivalent must preserve the host and protocol:

```nginx
location / {
	proxy_pass http://127.0.0.1:8080;
	proxy_set_header Host $host;
	proxy_set_header X-Forwarded-Proto $scheme;
	proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

### Direct access on a trusted network

If there is no proxy, set `server.addr = "0.0.0.0:8080"` in the config file and restart. Restrict the port with a firewall. Cookies and credentials are then sent over
plain HTTP, so use this only on a trusted network.

## Upgrades

For a manual install, replace `/usr/bin/querydeck` with the new binary and restart:

```sh
sudo systemctl restart querydeck
```

For the RPM package, upgrade with `sudo rpm -Uvh querydeck-<version>-1.<arch>.rpm` (or
`sudo dnf upgrade ./querydeck-<version>-1.<arch>.rpm`); an active service is restarted by
the package.

For the DEB package, install the new package with
`sudo dpkg -i querydeck-<version>-1_<arch>.deb`. dpkg keeps local conffile changes, and the
postinst restarts an active service.

For the Homebrew formula, run `brew upgrade querydeck` and restart the service with
`brew services restart querydeck`.

SQLite migrations run automatically on startup. Keep the data directory and encryption key
unchanged across upgrades.

## Running without systemd

For a small personal instance, the binary can be started directly:

```sh
mkdir -p data
./querydeck --addr 127.0.0.1:8080 --data-dir ./data
```

Use a process supervisor of your choice for anything long-lived. If you use an environment
key, set `QUERYDECK_SECRET_KEY` in the process environment.

## Optional: Docker on the build or test machine

`docker compose up -d --build` still works and produces the same single-service deployment
with an embedded UI. Set `QUERYDECK_GOPROXY` when the build host cannot reach
`proxy.golang.org`. The integration test suite starts its databases in Docker:

```sh
make test-integration
```

The test containers are databases only; QueryDeck itself runs as a normal local process in
the driver tests.
