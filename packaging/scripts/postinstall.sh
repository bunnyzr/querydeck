#!/bin/sh
set -e

if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  systemctl daemon-reload
  # A no-op on a fresh install; restarts the service when the package is upgraded.
  systemctl try-restart querydeck.service >/dev/null 2>&1 || true
fi

install -d -m 0700 -o querydeck -g querydeck /var/lib/querydeck 2>/dev/null ||
  { install -d -m 0700 /var/lib/querydeck && chown querydeck:querydeck /var/lib/querydeck; }

cat <<'EOF'
QueryDeck is installed.

  Configuration: /etc/querydeck/config.toml (0644)
  Secrets:       /etc/querydeck/querydeck.env (0600, optional)
  Data:          /var/lib/querydeck
  Service:       querydeck.service (listens on 127.0.0.1:8080 by default)

Start it with:
  systemctl enable --now querydeck

Open http://127.0.0.1:8080 (through an HTTPS reverse proxy) and create the
administrator account. The first administrator starts without a password.
EOF

exit 0
