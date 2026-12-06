#!/usr/bin/env bash
set -euo pipefail

# Maps a release version to the fields RPM and DEB packages require.
# Prints shell assignments for eval; the caller owns the display version.
#
#   0.1.2        -> RPM 0.1.2-1      DEB 0.1.2-1
#   0.1.2-alpha.1 -> RPM 0.1.2-0.alpha.1  DEB 0.1.2~alpha.1-1
#
# RPM puts the upstream version before the first hyphen, so a prerelease moves
# into the release field; DEB uses "~" so it sorts before the final version.
#
# DEB_FILE_VERSION is the same version with "~" replaced by ".": GitHub release
# assets discard "~", so the file name has to match what the download page shows.

version="${1:-}"

if ! [[ "$version" =~ ^([0-9]+\.[0-9]+\.[0-9]+)(-((alpha|beta|rc)\.[0-9]+))?$ ]]; then
  echo "version must be MAJOR.MINOR.PATCH or MAJOR.MINOR.PATCH-{alpha,beta,rc}.N, got: ${version:-<empty>}" >&2
  echo "Pass it explicitly, for example: make packages VERSION=0.1.2-alpha.1" >&2
  exit 1
fi

core="${BASH_REMATCH[1]}"
prerelease="${BASH_REMATCH[3]}"

rpm_release="1"
deb_version="$core"
if [ -n "$prerelease" ]; then
  rpm_release="0.${prerelease}"
  deb_version="${core}~${prerelease}"
fi

deb_file_version="${deb_version//\~/.}"

printf 'RPM_VERSION=%s\nRPM_RELEASE=%s\nDEB_VERSION=%s\nDEB_FILE_VERSION=%s\n' \
  "$core" "$rpm_release" "$deb_version" "$deb_file_version"
