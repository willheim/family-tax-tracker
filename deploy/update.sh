#!/usr/bin/env bash
# Gets the latest version from GitHub and restarts the app.
# Usage: sudo /opt/family-tax-tracker/deploy/update.sh
set -euo pipefail
cd /opt/family-tax-tracker
git pull --ff-only
command -v tesseract >/dev/null || apt-get install -y tesseract-ocr tesseract-ocr-eng poppler-utils
npm ci --omit=dev --no-audit --no-fund
cp deploy/family-tax-tracker.service deploy/family-tax-backup.service deploy/family-tax-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl restart family-tax-tracker
sleep 2
curl -fsS http://127.0.0.1:3010/api/health && echo " updated"
