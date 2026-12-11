#!/usr/bin/env bash
# Remove an IT club member. Run as root:  sudo bash /opt/itclub-ops/remove-member.sh <name>
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root (sudo)."; exit 1; }
MEMBERS=/etc/caddy/itclub-members.caddy
NAME="${1:-}"
grep -q "^$NAME " "$MEMBERS" 2>/dev/null || { echo "No member called '$NAME'. Members: $(cut -d' ' -f1 "$MEMBERS" | tr '\n' ' ')"; exit 1; }
TMP=$(mktemp); grep -v "^$NAME " "$MEMBERS" > "$TMP" || true
install -o root -g caddy -m 640 "$TMP" "$MEMBERS"; rm -f "$TMP"
if [ -s "$MEMBERS" ]; then
  systemctl reload caddy
else
  # Nobody left: switch the site off rather than leave it without a login.
  sed -i '\|^import /etc/caddy/itclub-site.caddy$|d' /etc/caddy/Caddyfile
  systemctl reload caddy
  echo "That was the last member: the site is switched off until someone is added."
fi
echo "$NAME removed."
