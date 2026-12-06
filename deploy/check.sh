#!/usr/bin/env bash
# Health check of the server and the app. Run: ~/check.sh
# Lines marked [CHECK] need a look; the guide says what each one means.
set -uo pipefail

ok()    { printf '  [ OK  ] %s\n' "$1"; }
check() { printf '  [CHECK] %s\n' "$1"; }
title() { printf '\n%s\n' "$1"; }

title "1. App"
info=$(pm2 jlist 2>/dev/null | node -e '
  let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
    const p = (JSON.parse(s || "[]")).find(x => x.name === "cfss");
    console.log(p ? p.pm2_env.status + " " + p.pm2_env.restart_time : "missing 0");
  });' 2>/dev/null || echo "missing 0")
status=${info%% *}
restarts=${info##* }
if [ "$status" = "online" ]; then ok "App is running"; else check "App is not running ($status). Try: pm2 restart cfss"; fi
if [ "$restarts" -gt 5 ] 2>/dev/null; then check "App restarted $restarts times. See: pm2 logs cfss --err --lines 50"; else ok "App restarts: $restarts"; fi
code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/login || true)
case "$code" in 200|307|308) ok "Website answers" ;; *) check "Website does not answer (code: ${code:-none})" ;; esac
if [ "$(systemctl is-active nginx)" = "active" ]; then ok "Nginx is running"; else check "Nginx is not running. Try: sudo systemctl restart nginx"; fi

title "2. Space and memory"
used=$(df --output=pcent / | tail -1 | tr -dc '0-9')
if [ "$used" -ge 80 ]; then check "Disk is $used% full. Run: ~/clean.sh"; else ok "Disk is $used% full"; fi
avail=$(free -m | awk '/^Mem:/ {print $7}')
if [ "$avail" -lt 150 ]; then check "Only $avail MB memory free"; else ok "Memory free: $avail MB"; fi
load=$(cut -d' ' -f1 /proc/loadavg); cores=$(nproc)
if awk -v l="$load" -v c="$cores" 'BEGIN { exit !(l > c) }'; then check "Server is busy (load $load, $cores CPU)"; else ok "Server load: $load ($cores CPU)"; fi

title "3. Updates"
pending=$(apt list --upgradable 2>/dev/null | grep -c upgradable || true)
if [ "$pending" -gt 0 ]; then check "$pending updates waiting. Run: sudo apt update && sudo apt upgrade -y"; else ok "System is up to date"; fi
if [ -f /var/run/reboot-required ]; then check "Restart needed. Outside class hours run: sudo reboot"; else ok "No restart needed"; fi

title "4. Security (asks for your password)"
if sudo ufw status | grep -q "Status: active"; then ok "Firewall is on"; else check "Firewall is OFF. Run: sudo ufw enable"; fi
open=$(sudo ss -tlnH | awk '{print $4}' | grep -vE '^(127\.0\.0\.1|\[::1\]|127\.0\.0\.53%lo|127\.0\.0\.54):' | grep -vE ':(22|80|443)$' || true)
if [ -n "$open" ]; then check "Unexpected open ports: $(echo "$open" | tr '\n' ' ')"; else ok "Only ports 22, 80 and 443 are open"; fi
banned=$(sudo fail2ban-client status sshd 2>/dev/null | awk -F: '/Currently banned/ {gsub(/[ \t]/, "", $2); print $2}')
if [ -n "$banned" ]; then ok "Fail2ban is on, blocking $banned address(es) now"; else check "Fail2ban is not running. Run: sudo systemctl restart fail2ban"; fi
envmode=$(stat -c '%a' /var/www/cfss/.env.local 2>/dev/null || echo missing)
if [ "$envmode" = "600" ]; then ok ".env.local is private"; else check ".env.local permission is $envmode. Run: chmod 600 /var/www/cfss/.env.local"; fi
days=$(sudo certbot certificates 2>/dev/null | grep -oE 'VALID: [0-9]+' | head -1 | tr -dc '0-9')
if [ -z "$days" ]; then check "No HTTPS certificate found"; elif [ "$days" -lt 15 ]; then check "HTTPS certificate ends in $days days. Run: sudo certbot renew"; else ok "HTTPS certificate valid for $days more days"; fi

title "5. Last 5 logins to this server (check you know them)"
last -n 5 -a | grep -v '^$' | grep -v '^wtmp' | sed 's/^/  /'

title "6. Latest app errors"
if [ -s "$HOME/.pm2/logs/cfss-error.log" ]; then tail -n 5 "$HOME/.pm2/logs/cfss-error.log" | sed 's/^/  /'; else echo "  none"; fi
echo
