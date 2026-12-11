#!/usr/bin/env bash
# Install or update the IT club maintenance site. Run as root:
#   bash ops/install.sh <site address> "<name>=<url>,<name>=<url>"
# for example:
#   bash ops/install.sh itclub.example.org "CFSS=https://rooms.example.org/login,Inventory=https://example.org/"
# The addresses are stored only on the server, not in this repository.
# Safe to run again. The site goes online when the first member is added
# (bash /opt/itclub-ops/add-member.sh <name>).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root (sudo)."; exit 1; }
SRC=$(cd "$(dirname "$0")" && pwd)
DEST=/opt/itclub-ops
DOMAIN="${1:-}"
SITES="${2:-}"
[[ "$DOMAIN" =~ ^[a-z0-9.-]+$ ]] || { echo "Give the site address first, e.g. itclub.example.org"; exit 1; }
[[ "$SITES" == *=http* ]] || { echo "Give the sites to check second, e.g. \"CFSS=https://rooms.example.org/login\""; exit 1; }

echo "==> Copying the app to $DEST"
mkdir -p "$DEST"
cp -r "$SRC/server.mjs" "$SRC/lib" "$SRC/public" "$SRC/add-member.sh" "$SRC/remove-member.sh" "$DEST/"
chown -R root:root "$DEST"; chmod -R a+rX,go-w "$DEST"; chmod 700 "$DEST"/*-member.sh

echo "==> Service"
install -m 644 "$SRC/itclub-ops.service" /etc/systemd/system/itclub-ops.service
mkdir -p /etc/systemd/system/itclub-ops.service.d
printf '[Service]\nEnvironment="SITES=%s"\n' "$SITES" > /etc/systemd/system/itclub-ops.service.d/sites.conf
systemctl daemon-reload
systemctl enable --now itclub-ops >/dev/null
systemctl restart itclub-ops

echo "==> Caddy settings for $DOMAIN (switched on with the first member)"
# Created by caddy's user; a log made by root would stop Caddy reloading.
[ -f /var/log/caddy/itclub.log ] || install -o caddy -g caddy -m 640 /dev/null /var/log/caddy/itclub.log
[ -f /etc/caddy/itclub-members.caddy ] || install -o root -g caddy -m 640 /dev/null /etc/caddy/itclub-members.caddy
cat > /etc/caddy/itclub-site.caddy <<CADDY
# IT club maintenance site. Members: /etc/caddy/itclub-members.caddy
$DOMAIN {
	import visit_log itclub
	basic_auth {
		import /etc/caddy/itclub-members.caddy
	}
	reverse_proxy 127.0.0.1:3200 {
		header_up X-Auth-User {http.auth.user.id}
	}
	header {
		Strict-Transport-Security "max-age=31536000"
		X-Robots-Tag "noindex, nofollow"
		-Server
	}
}
CADDY

echo "==> fail2ban: block an address after 5 wrong passwords in 10 minutes"
cat > /etc/fail2ban/filter.d/caddy-itclub.conf <<'F2B'
# A wrong member password: the request carried a login and got 401.
[Definition]
failregex = "client_ip":"<HOST>".*"Authorization":\["REDACTED"\].*"status":401
datepattern = "ts":\s*{EPOCH}
F2B
cat > /etc/fail2ban/jail.d/caddy-itclub.local <<'F2B'
[caddy-itclub]
enabled  = true
port     = http,https
filter   = caddy-itclub
logpath  = /var/log/caddy/itclub.log
backend  = polling
maxretry = 5
findtime = 10m
bantime  = 1h
F2B
systemctl reload fail2ban

if [ -s /etc/caddy/itclub-members.caddy ]; then
  bash "$DEST/add-member.sh" --reload-only
else
  echo
  echo "Installed. Add the first member to switch the site on:"
  echo "  sudo bash $DEST/add-member.sh <name>"
fi
