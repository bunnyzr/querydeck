#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

VERSION="${1:-}"
ARM64_SHA="${2:-}"
AMD64_SHA="${3:-}"

if [ -z "$VERSION" ] || [ -z "$ARM64_SHA" ] || [ -z "$AMD64_SHA" ]; then
  echo "usage: $0 <version> <darwin-arm64-sha256> <darwin-amd64-sha256>" >&2
  exit 1
fi

if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "the Homebrew formula only tracks stable MAJOR.MINOR.PATCH versions; got: $VERSION" >&2
  exit 1
fi

if ! [[ "$ARM64_SHA" =~ ^[0-9a-f]{64}$ ]] || ! [[ "$AMD64_SHA" =~ ^[0-9a-f]{64}$ ]]; then
  echo "checksums must be lowercase SHA-256 hex strings" >&2
  exit 1
fi

formula="Formula/querydeck.rb"
current=$(sed -n 's/^  version "\(.*\)"$/\1/p' "$formula")
if [ -z "$current" ]; then
  echo "could not read the version from $formula" >&2
  exit 1
fi

if [ "$current" != "$VERSION" ]; then
  newest=$(printf '%s\n%s\n' "$current" "$VERSION" | sort -V | tail -n 1)
  if [ "$newest" = "$current" ]; then
    echo "formula is already at $current, which is newer than $VERSION; not downgrading"
    exit 0
  fi
fi

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
sed -E \
  -e "s/^  version \".*\"$/  version \"${VERSION}\"/" \
  -e "/^  on_arm do$/,/^  end$/ s/^    sha256 \".*\"$/    sha256 \"${ARM64_SHA}\"/" \
  -e "/^  on_intel do$/,/^  end$/ s/^    sha256 \".*\"$/    sha256 \"${AMD64_SHA}\"/" \
  "$formula" > "$tmp"

chmod 0644 "$tmp"
mv "$tmp" "$formula"
trap - EXIT

ruby -c "$formula" >/dev/null
echo "updated $formula to ${VERSION}"
