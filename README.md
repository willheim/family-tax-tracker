# Family Tax Tracker

A private web app (PWA) for the family's Canadian tax records: receipts for the
business car, medical, dental, optometry, the work phone and tuition, a simple
mileage log, and a plain-text year-end report including a T777 worksheet.

It runs on our Linode and is reached only through Tailscale, with HTTPS from
`tailscale serve`. There is no login. Only devices on the tailnet can open it.

## What's where

| Path | What |
| --- | --- |
| `server/index.js` | Web server and API (Express + SQLite) |
| `server/tax.js` | Tax maths and the text reports (T777, CRA lease limits) |
| `server/receipts.js` | Reads receipt photos/PDFs with Claude |
| `server/maps.js` | Address lookup and driving distances (OpenRouteService or Google) |
| `server/push.js` | Dec 31 / Jan 1 odometer reminders |
| `public/` | The phone app (plain HTML/CSS/JS, works offline) |
| `deploy/` | Install, update and backup scripts for the server |

Data lives on the server in `/var/lib/family-tax-tracker` (database + receipt
files), never in this repository. Settings and keys are in
`/etc/family-tax-tracker.env` (see `deploy/env.example`).

## Server commands

```
sudo /opt/family-tax-tracker/deploy/update.sh       # install the latest version
sudo systemctl status family-tax-tracker            # is it running?
sudo journalctl -u family-tax-tracker -n 50         # recent log
sudo systemctl start family-tax-backup              # run a backup now
```

## Running locally

```
npm install
DATA_DIR=./data npm start     # http://127.0.0.1:3010
npm test
```

Review every figure with an accountant before filing.
