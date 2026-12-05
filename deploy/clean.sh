#!/usr/bin/env bash
# Free disk space safely. Run: ~/clean.sh   (asks for your password)
set -uo pipefail

before=$(df --output=used -BM / | tail -1 | tr -dc '0-9')

echo "==> Old app logs";        pm2 flush cfss >/dev/null 2>&1
echo "==> System logs older than 14 days"; sudo journalctl --vacuum-time=14d -q
echo "==> Unused system packages"; sudo apt-get autoremove --purge -y -qq >/dev/null; sudo apt-get clean
echo "==> npm download cache";  npm cache clean --force >/dev/null 2>&1
echo "==> A version that did not work"; rm -rf /var/www/cfss-broken
echo "==> App build cache";     rm -rf /var/www/cfss/.next/cache

after=$(df --output=used -BM / | tail -1 | tr -dc '0-9')
echo
echo "Freed $((before - after)) MB. Disk now:"
df -h / | tail -1 | awk '{print "  used " $3 " of " $2 " (" $5 "), free " $4}'
