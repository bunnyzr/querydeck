#!/bin/sh
set -e

if ! getent group querydeck >/dev/null 2>&1; then
  groupadd --system querydeck
fi

if ! getent passwd querydeck >/dev/null 2>&1; then
  useradd --system --gid querydeck --home-dir /var/lib/querydeck \
    --no-create-home --shell /sbin/nologin --comment "QueryDeck" querydeck
fi

exit 0
