# Static releases and optional cgo host builds

## Context

QueryDeck ships as a single binary and publishes Linux and macOS artifacts built with
`CGO_ENABLED=0`. Pure-Go binaries are static, run on musl and older glibc hosts, and can be
cross-compiled from one machine. The pure Go resolver reads `/etc/resolv.conf` and
`/etc/hosts` directly and does not run NSS modules or OS-specific scoped resolution, so
database hostnames that depend on those mechanisms fail to resolve.

Go's cgo resolver calls libc `getaddrinfo`, which follows `/etc/nsswitch.conf` and loads
NSS modules. It is only available when the binary is built with cgo, and it produces a
binary linked against the host C library.

## Decision

- Release archives, packages, and the container image remain `CGO_ENABLED=0`.
- `make build` defaults to `CGO_ENABLED=0` and accepts `CGO_ENABLED=1` to build a host binary
  against the target machine's C library:
  `make build CGO_ENABLED=1`.
- In a cgo build, Go uses the cgo resolver when the system NSS configuration needs it;
  `GODEBUG=netdns=cgo` forces libc resolution.
- cgo builds are not cross-compiled or published. Build them on the target platform with a C
  compiler and the platform's libc headers.

## Consequences

- Default `make build` and all release artifacts keep the existing static, reproducible
  behavior.
- Deployments using NSS-backed or scoped DNS can run their own cgo-enabled host binary.
- Such a binary depends on the host C library and its ABI, including glibc on Linux, and is
  not a portable package.

## Rejected

- **Pure-Go NSS support.** Loading arbitrary `libnss_*.so` modules requires libc or a
  reimplementation of each module's protocol; the standard library intentionally does not
  do this.
- **Publishing cgo release artifacts.** They would stop being static, fail on musl/Alpine
  and older glibc hosts, and require per-target C toolchains and SDKs for cross-compilation.
- **A runtime resolver switch without cgo.** `GODEBUG=netdns` can only choose between the
  resolvers compiled into the binary, so a `CGO_ENABLED=0` binary can never call libc.
