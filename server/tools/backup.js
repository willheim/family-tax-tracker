// Nightly backup: a consistent copy of the database plus all receipt files.
// Keeps 14 daily and 24 monthly database copies here; deploy/backup.sh then
// copies everything off the server (rclone) if a remote is configured.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { db } from '../db.js';

const dir = path.join(config.backupDir, 'db');
fs.mkdirSync(dir, { recursive: true });
const day = new Date().toLocaleDateString('en-CA', { timeZone: config.timezone });
const target = path.join(dir, `tax-${day}.sqlite`);
await db.backup(target);
if (day.endsWith('-01')) fs.copyFileSync(target, path.join(dir, `monthly-tax-${day.slice(0, 7)}.sqlite`));

const files = fs.readdirSync(dir).sort();
const daily = files.filter((f) => f.startsWith('tax-'));
const monthly = files.filter((f) => f.startsWith('monthly-'));
for (const f of daily.slice(0, Math.max(0, daily.length - 14))) fs.rmSync(path.join(dir, f));
for (const f of monthly.slice(0, Math.max(0, monthly.length - 24))) fs.rmSync(path.join(dir, f));
console.log(`Backup saved: ${target}`);
