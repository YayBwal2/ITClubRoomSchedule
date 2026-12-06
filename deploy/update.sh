#!/usr/bin/env bash
# Install or update the app on the server, keeping the previous version for ~/rollback.sh.
#
# Before running, upload to your home folder on the server:
#   cfss.tgz     the app (every time)
#   .env.local   the settings (the first time, or when they change)
# Then run:  ~/update.sh   (the very first time: bash ~/cfss-setup/deploy/update.sh)
set -euo pipefail

# Everything runs inside main(), so bash reads the whole file before it starts.
# (This file replaces itself near the end.)
main() {
APP=${CFSS_ROOT:-/var/www}/cfss
NEW=${CFSS_ROOT:-/var/www}/cfss-new
PREV=${CFSS_ROOT:-/var/www}/cfss-prev
ARCHIVE="$HOME/cfss.tgz"

[ -f "$ARCHIVE" ] || { echo "Not found: $ARCHIVE. Upload cfss.tgz first."; exit 1; }
if [ -f "$HOME/.env.local" ]; then
  ENV_FILE="$HOME/.env.local"
elif [ -f "$APP/.env.local" ]; then
  ENV_FILE="$APP/.env.local"
else
  echo "No .env.local found. Upload it to your home folder first."
  exit 1
fi

say "Unpacking the new version"
rm -rf "$NEW"
mkdir -p "$NEW"
tar -xzf "$ARCHIVE" -C "$NEW"
cp "$ENV_FILE" "$NEW/.env.local"
chmod 600 "$NEW/.env.local"

say "Installing packages (takes a few minutes)"
cd "$NEW"
npm ci --no-audit --no-fund

say "Building the app (takes a few minutes)"
npm run build

say "Switching to the new version"
cd /
if [ -d "$APP" ]; then
  rm -rf "$PREV"
  mv "$APP" "$PREV"
fi
mv "$NEW" "$APP"

if pm2 describe cfss >/dev/null 2>&1; then
  pm2 restart cfss --update-env
else
  # First install: start the app, start it again after every reboot, and keep its logs small.
  pm2 start "$APP/node_modules/next/dist/bin/next" --name cfss --cwd "$APP" -- start -H 127.0.0.1 -p 3000
  sudo env PATH="$PATH" "$(command -v pm2)" startup systemd -u "$USER" --hp "$HOME" >/dev/null
  pm2 install pm2-logrotate >/dev/null
  pm2 set pm2-logrotate:max_size 10M >/dev/null
  pm2 set pm2-logrotate:retain 14 >/dev/null
fi
pm2 save >/dev/null

# The uploaded copies are no longer needed.
if [ "$ENV_FILE" = "$HOME/.env.local" ]; then rm -f "$HOME/.env.local"; fi
rm -f "$ARCHIVE"
rm -rf "$HOME/cfss-setup"
# Put the newest helper scripts in the home folder. mv swaps in a new file
# instead of writing over the one that may be running now.
for f in "$APP"/deploy/*.sh; do
  name=$(basename "$f")
  tr -d '\r' < "$f" > "$HOME/.$name.new"   # drop Windows line endings, if any
  chmod 755 "$HOME/.$name.new"
  mv -f "$HOME/.$name.new" "$HOME/$name"
done

say "Checking the website"
code=""
for _ in $(seq 1 20); do
  code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/login || true)
  case "$code" in
    200|307|308)
      echo "OK: the new version is running."
      exit 0
      ;;
  esac
  sleep 2
done
echo "PROBLEM: the website did not answer (last code: ${code:-none})."
echo "See the error:              pm2 logs cfss --lines 50"
echo "Go back to the old version: ~/rollback.sh"
exit 1
}

say() { printf '\n==> %s\n' "$1"; }
main "$@"
