#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

if [ -n "${VERSION:-}" ]; then
  printf '%s\n' "$VERSION"
  exit 0
fi

if described=$(git describe --tags --always --dirty 2>/dev/null); then
  printf '%s\n' "${described#v}"
else
  printf 'dev\n'
fi
