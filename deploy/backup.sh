#!/usr/bin/env bash
# Nightly copy of all CFSS data into ~/backups (newest 30 kept).
# Installed by ~/update.sh; runs from cron at 2:00 AM Myanmar time. Run by hand: ~/backup.sh
set -euo pipefail
mkdir -p "$HOME/backups"
cd /var/www/cfss
node scripts/backup-firestore.mjs --out "$HOME/backups" --keep 30 >> "$HOME/backups/backup.log" 2>&1
tail -n 1 "$HOME/backups/backup.log"
