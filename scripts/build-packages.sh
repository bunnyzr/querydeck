#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

VERSION="${VERSION:?VERSION is required}"
NFPM_VERSION="${NFPM_VERSION:-v2.49.0}"
FORMATS="${1:-all}"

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
        target="dist/querydeck-${VERSION}-1.${rpm_arch}.rpm"
        ;;
      deb)
        account_dep="passwd"
        target="dist/querydeck_${VERSION}-1_${arch}.deb"
        ;;
    esac

    config="nfpm-${arch}-${format}.tmp.yaml"
    sed \
      -e "s|\${VERSION}|${VERSION}|g" \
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
