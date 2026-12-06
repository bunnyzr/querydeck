#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

VERSION="${VERSION:?VERSION is required}"

eval "$(./scripts/version-parts.sh "$VERSION")"

cd dist

shopt -s nullglob
files=(
  querydeck-linux-*
  querydeck-darwin-*
  "querydeck_${VERSION}_"*.tar.gz
  "querydeck-${RPM_VERSION}-${RPM_RELEASE}."*.rpm
  "querydeck_${DEB_FILE_VERSION}-1_"*.deb
)

if [ ${#files[@]} -eq 0 ]; then
  echo "no release artifacts found in dist/" >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "${files[@]}" > SHA256SUMS
else
  shasum -a 256 "${files[@]}" > SHA256SUMS
fi

echo "Checksums written to dist/SHA256SUMS."
