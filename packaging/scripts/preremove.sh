#!/bin/sh
set -e

# RPM passes 0 on a full removal; dpkg passes "remove". Upgrades skip this.
case "${1:-}" in
  0|remove)
    if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
      systemctl disable --now querydeck.service >/dev/null 2>&1 || true
    fi
    ;;
esac

exit 0
