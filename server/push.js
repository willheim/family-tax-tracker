// Web push reminders for the odometer: Dec 31 at 8 p.m. and, if the reading
// is still missing, Jan 1 at 9 a.m. Times are in config.timezone.
import * as webpush from 'web-push';
import cron from 'node-cron';
import { config } from './config.js';
import { db, getSetting } from './db.js';

export const pushReady = () => Boolean(config.vapidPublic && config.vapidPrivate);
if (pushReady()) webpush.setVapidDetails(config.vapidSubject, config.vapidPublic, config.vapidPrivate);

export function saveSubscription(sub, label) {
  db.prepare(`INSERT INTO push_subs (endpoint, sub, label) VALUES (?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET sub = excluded.sub, label = excluded.label`).run(sub.endpoint, JSON.stringify(sub), label || null);
}

export async function sendToAll(payload) {
  if (!pushReady()) return { sent: 0, failed: 0 };
  let sent = 0, failed = 0;
  for (const row of db.prepare('SELECT * FROM push_subs').all()) {
    try {
      await webpush.sendNotification(JSON.parse(row.sub), JSON.stringify(payload), { TTL: 6 * 3600 });
      sent++;
    } catch (e) {
      failed++;
      if (e.statusCode === 404 || e.statusCode === 410) db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(row.endpoint);
      else console.warn('push failed:', e.statusCode, e.body || e.message);
    }
  }
  return { sent, failed };
}

async function remind(key, payload) {
  if (!getSetting('remindersOn')) return;
  if (db.prepare('SELECT 1 FROM sent_reminders WHERE key = ?').get(key)) return;
  await sendToAll(payload);
  db.prepare('INSERT INTO sent_reminders (key) VALUES (?)').run(key);
}

export function startReminders() {
  const tz = { timezone: config.timezone };
  cron.schedule('0 20 31 12 *', () => {
    const y = new Date().getFullYear();
    remind(`dec31-${y}`, { title: 'Odometer photo time', body: `Snap the odometer before midnight. It closes out ${y} and starts ${y + 1}.`, url: '/#mileage' });
  }, tz);
  cron.schedule('0 9 1 1 *', () => {
    const prev = new Date().getFullYear() - 1;
    const has = db.prepare(`SELECT 1 FROM odometer WHERE year = ? AND kind = 'end' AND km IS NOT NULL`).get(prev);
    if (!has) remind(`jan1-${prev + 1}`, { title: 'Odometer reading missed', body: `Snap the odometer now. It counts as the Dec 31, ${prev} reading and starts ${prev + 1}.`, url: '/#mileage' });
  }, tz);
}
