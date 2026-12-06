#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

VERSION="${VERSION:?VERSION is required}"
NFPM_VERSION="${NFPM_VERSION:-v2.49.0}"
FORMATS="${1:-all}"

eval "$(./scripts/version-parts.sh "$VERSION")"

case "$FORMATS" in
  rpm|deb|all) ;;
  *)
    echo "usage: $0 [rpm|deb|all]" >&2
    exit 1
    ;;
esac

mkdir -p dist
trap 'rm -f nfpm-*.tmp.yaml' EXIT

for entry in amd64:x86_64 arm64:aarch64; do
  arch="${entry%%:*}"
  rpm_arch="${entry##*:}"
  binary="dist/querydeck-linux-${arch}"

  if [ ! -x "$binary" ]; then
    echo "missing $binary; run 'make release' first" >&2
    exit 1
  fi

  for format in rpm deb; do
    if [ "$FORMATS" != "all" ] && [ "$FORMATS" != "$format" ]; then
      continue
    fi

    case "$format" in
      rpm)
        account_dep="shadow-utils"
        package_version="$RPM_VERSION"
        package_release="$RPM_RELEASE"
        target="dist/querydeck-${RPM_VERSION}-${RPM_RELEASE}.${rpm_arch}.rpm"
        ;;
      deb)
        account_dep="passwd"
        # DEB appends the release to the version; keep the prerelease marker in
        # the version so 0.1.2~alpha.1-1 sorts before 0.1.2-1. The file name uses
        # the GitHub-safe form because "~" is discarded from release assets.
        package_version="$DEB_VERSION"
        package_release="1"
        target="dist/querydeck_${DEB_FILE_VERSION}-1_${arch}.deb"
        ;;
    esac

    config="nfpm-${arch}-${format}.tmp.yaml"
    sed \
      -e "s|\${VERSION}|${package_version}|g" \
      -e "s|\${RELEASE}|${package_release}|g" \
      -e "s|\${ARCH}|${arch}|g" \
      -e "s|\${ACCOUNT_DEP}|${account_dep}|g" \
      packaging/nfpm.yaml > "$config"

    go run "github.com/goreleaser/nfpm/v2/cmd/nfpm@${NFPM_VERSION}" package \
      --config "$config" \
      --target "$target"

    rm -f "$config"
  done
done

echo "Packages written to dist/."
