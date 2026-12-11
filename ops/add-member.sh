#!/usr/bin/env bash
# Add an IT club member, or change their password. Run as root:
#   sudo bash /opt/itclub-ops/add-member.sh <name>
# You type the password; only a scrambled copy (bcrypt) is stored.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root (sudo)."; exit 1; }
MEMBERS=/etc/caddy/itclub-members.caddy
CADDYFILE=/etc/caddy/Caddyfile
IMPORT="import /etc/caddy/itclub-site.caddy"

reload() {
  grep -qxF "$IMPORT" "$CADDYFILE" || printf '\n%s\n' "$IMPORT" >> "$CADDYFILE"
  # Checked first; if anything is wrong, Caddy keeps running as before.
  if caddy validate --config "$CADDYFILE" --adapter caddyfile >/tmp/itclub-validate.txt 2>&1; then
    chown caddy:caddy /var/log/caddy/itclub.log 2>/dev/null || true
    systemctl reload caddy && echo "Caddy reloaded."
  else
    tail -3 /tmp/itclub-validate.txt; echo "Caddy settings not valid: nothing was switched on."; exit 1
  fi
}

if [ "${1:-}" = "--reload-only" ]; then reload; exit 0; fi
NAME="${1:-}"
[[ "$NAME" =~ ^[a-z0-9._-]{2,32}$ ]] || { echo "Give a name: 2-32 lowercase letters, digits, dot, dash or underscore."; exit 1; }

# Read here so the length can be checked; it is handed to Caddy through a pipe,
# never on the command line, and only the scrambled form is kept.
read -rsp "Password for $NAME (at least 12 characters; nothing shows while typing): " PW; echo
[ ${#PW} -ge 12 ] || { echo "Too short: use at least 12 characters."; exit 1; }
read -rsp "Type it again: " PW2; echo
[ "$PW" = "$PW2" ] || { echo "The two passwords are different."; exit 1; }
HASH=$(printf '%s\n%s\n' "$PW" "$PW" | caddy hash-password 2>/dev/null)
unset PW PW2
[[ "$HASH" == \$2* ]] || { echo "No password set."; exit 1; }

TMP=$(mktemp)
grep -v "^$NAME " "$MEMBERS" > "$TMP" || true
echo "$NAME $HASH" >> "$TMP"
install -o root -g caddy -m 640 "$TMP" "$MEMBERS"; rm -f "$TMP"
reload
echo "$NAME can now sign in."
