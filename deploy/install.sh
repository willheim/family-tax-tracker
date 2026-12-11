#!/usr/bin/env bash
# First-time install on the Linode (Ubuntu or Debian). Safe to run again.
# Usage: sudo bash install.sh [https-port]
set -euo pipefail
HTTPS_PORT="${1:-443}"
APP=/opt/family-tax-tracker
VAR=/var/lib/family-tax-tracker
ENVF=/etc/family-tax-tracker.env

[ "$(id -u)" = 0 ] || { echo "Please run with sudo."; exit 1; }
say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }

say "Checking Node.js"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  apt-get update -y && apt-get install -y ca-certificates curl gnupg
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
apt-get install -y build-essential python3 rclone tesseract-ocr tesseract-ocr-eng poppler-utils >/dev/null 2>&1 || true
node -v

say "Creating the app user and folders"
id taxapp >/dev/null 2>&1 || useradd --system --home "$VAR" --shell /usr/sbin/nologin taxapp
mkdir -p "$VAR/data" "$VAR/backups"
chown -R taxapp:taxapp "$VAR"
chmod 750 "$VAR"

say "Installing app packages"
cd "$APP"
npm ci --omit=dev --no-audit --no-fund

say "Settings file"
if [ ! -f "$ENVF" ]; then
  cp deploy/env.example "$ENVF"
  KEYS=$(node server/tools/vapid.js)
  sed -i "s|^VAPID_PUBLIC_KEY=.*|$(echo "$KEYS" | grep PUBLIC)|; s|^VAPID_PRIVATE_KEY=.*|$(echo "$KEYS" | grep PRIVATE)|" "$ENVF"
  echo "Created $ENVF with new push keys."
fi
chown root:taxapp "$ENVF"; chmod 640 "$ENVF"

say "Starting the app service and nightly backup"
cp deploy/family-tax-tracker.service deploy/family-tax-backup.service deploy/family-tax-backup.timer /etc/systemd/system/
chmod +x deploy/*.sh
systemctl daemon-reload
systemctl enable --now family-tax-tracker family-tax-backup.timer
systemctl restart family-tax-tracker
sleep 2
curl -fsS http://127.0.0.1:3010/api/health && echo

say "Publishing on your tailnet with HTTPS (port $HTTPS_PORT)"
tailscale serve --bg --https="$HTTPS_PORT" http://127.0.0.1:3010
tailscale serve status

say "Done. Open the https address above on your phone (with Tailscale on)."
