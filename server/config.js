// Settings come from environment variables. On the server they live in
// /etc/family-tax-tracker.env (see deploy/env.example).
import fs from 'node:fs';
import path from 'node:path';

const envFile = process.env.ENV_FILE || '.env';
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const dataDir = path.resolve(process.env.DATA_DIR || './data');

export const config = {
  port: Number(process.env.PORT || 3010),
  host: process.env.HOST || '127.0.0.1',
  dataDir,
  dbPath: path.join(dataDir, 'tax.sqlite'),
  filesDir: path.join(dataDir, 'files'),
  backupDir: path.resolve(process.env.BACKUP_DIR || path.join(dataDir, '..', 'backups')),
  timezone: process.env.TZ_NAME || 'America/Toronto',
  salesTaxRate: Number(process.env.SALES_TAX_RATE || 0.13),
  anthropicKey: process.env.ANTHROPIC_API_KEY || '',
  receiptReader: (process.env.RECEIPT_READER || 'auto').toLowerCase(),
  receiptModel: process.env.RECEIPT_MODEL || 'claude-opus-5-5',
  orsKey: process.env.ORS_API_KEY || '',
  googleMapsKey: process.env.GOOGLE_MAPS_API_KEY || '',
  vapidPublic: process.env.VAPID_PUBLIC_KEY || '',
  vapidPrivate: process.env.VAPID_PRIVATE_KEY || '',
  vapidSubject: process.env.VAPID_SUBJECT || 'mailto:admin@localhost',
  // Comma-separated Tailscale logins allowed in (empty = anyone on the tailnet).
  allowedUsers: (process.env.ALLOWED_TAILSCALE_USERS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  version: '1.0.3'
};

fs.mkdirSync(config.filesDir, { recursive: true });
