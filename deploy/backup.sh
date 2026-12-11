#!/usr/bin/env bash
# Nightly backup. Runs as root from the systemd timer.
set -euo pipefail
cd /opt/family-tax-tracker
sudo -u taxapp --preserve-env=DATA_DIR,BACKUP_DIR,TZ_NAME ENV_FILE=/nonexistent node server/tools/backup.js
if [ -n "${RCLONE_REMOTE:-}" ]; then
  # Copies the database backups and every receipt file off the server.
  # "copy" never deletes on the remote, so nothing is lost there.
  rclone copy "$BACKUP_DIR/db" "$RCLONE_REMOTE/db" --config /root/.config/rclone/rclone.conf
  rclone copy "$DATA_DIR/files" "$RCLONE_REMOTE/files" --config /root/.config/rclone/rclone.conf
  echo "Copied to $RCLONE_REMOTE"
fi
