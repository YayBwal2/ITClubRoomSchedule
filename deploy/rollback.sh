#!/usr/bin/env bash
# Go back to the version that was running before the last ~/update.sh.
set -euo pipefail

APP=${CFSS_ROOT:-/var/www}/cfss
PREV=${CFSS_ROOT:-/var/www}/cfss-prev
BROKEN=${CFSS_ROOT:-/var/www}/cfss-broken

[ -d "$PREV" ] || { echo "There is no previous version to go back to."; exit 1; }
rm -rf "$BROKEN"
mv "$APP" "$BROKEN"
mv "$PREV" "$APP"
pm2 restart cfss --update-env
pm2 save >/dev/null
echo "OK: back on the previous version."
echo "The version that did not work is kept in $BROKEN (~/clean.sh deletes it)."
