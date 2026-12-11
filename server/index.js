import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import { ZipArchive } from 'archiver';
import { config } from './config.js';
import { db, getSetting, setSetting, allSettings, SETTING_KEYS } from './db.js';
import { CATEGORIES, CAR_TYPES, HEALTH, claimable, mileageTotals, t777Numbers, buildSummary, buildT777, round2 } from './tax.js';
import { readReceipt, receiptReaderReady, receiptReaderName } from './receipts.js';
import { geocode, legKm, setLegKm, forgetLegs, mapProvider } from './maps.js';
import { pushReady, saveSubscription, sendToAll, startReminders } from './push.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// Only people on the tailnet reach this app (tailscale serve). Optionally limit to named logins.
app.use((req, res, next) => {
  if (!config.allowedUsers.length) return next();
  const who = String(req.get('Tailscale-User-Login') || '').toLowerCase();
  if (config.allowedUsers.includes(who)) return next();
  res.status(403).send('Not allowed');
});

const ALLOWED_MIME = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'application/pdf': '.pdf' };
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(config.filesDir, 'incoming');
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) => cb(null, crypto.randomUUID() + (ALLOWED_MIME[file.mimetype] || ''))
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, Boolean(ALLOWED_MIME[file.mimetype]))
});

/** Move an uploaded file into files/<year>/ and return its stored relative path. */
function keepFile(file, year) {
  const dir = path.join(config.filesDir, String(year));
  fs.mkdirSync(dir, { recursive: true });
  const rel = path.join(String(year), path.basename(file.path));
  fs.renameSync(file.path, path.join(config.filesDir, rel));
  return rel;
}
function incomingPath(token) {
  if (!/^[0-9a-f-]{36}\.(jpg|png|webp|gif|pdf)$/.test(token || '')) return null;
  const p = path.join(config.filesDir, 'incoming', token);
  return fs.existsSync(p) ? p : null;
}

const currentYear = () => Number(new Date().toLocaleDateString('en-CA', { timeZone: config.timezone, year: 'numeric' }));
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: config.timezone });
const yearOf = (req) => Number(req.query.year || req.body?.year) || currentYear();
const asyncH = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------- Mileage helpers ----------
async function legsForDay(day) {
  const stops = JSON.parse(day.stops || '[]');
  const places = new Map(db.prepare('SELECT * FROM places').all().map((p) => [String(p.id), p]));
  const out = [];
  let prev = 'home';
  for (const id of stops) {
    const to = places.get(String(id));
    if (!to) continue;
    const { km, source } = await legKm(prev, id);
    out.push({ from: prev, to: String(id), fromName: prev === 'home' ? 'Home' : places.get(prev)?.name, toName: to.name, km, source, work: Boolean(to.work) });
    prev = String(id);
  }
  if (out.length && day.end_home) {
    const last = places.get(prev);
    const { km, source } = await legKm(prev, 'home');
    out.push({ from: prev, to: 'home', fromName: last?.name, toName: 'Home', km, source, work: Boolean(last?.work) });
  }
  return out;
}

async function yearMileage(year) {
  const days = db.prepare(`SELECT * FROM days WHERE date LIKE ?`).all(`${year}-%`);
  const legs = [];
  for (const d of days) legs.push(...(await legsForDay(d)));
  const trips = db.prepare(`SELECT * FROM trips WHERE date LIKE ? ORDER BY date DESC`).all(`${year}-%`).map((t) => ({ ...t, work: Boolean(t.work) }));
  const odo = odometerFor(year);
  return { ...mileageTotals({ legs, trips, odoStart: odo.start, odoEnd: odo.end, odoCheck: odo.check }), trips, odo, daysLogged: days.filter((d) => JSON.parse(d.stops).length).length };
}

function odometerFor(year) {
  const rows = db.prepare('SELECT * FROM odometer WHERE year = ?').all(year);
  const get = (k) => rows.find((r) => r.kind === k);
  let start = get('start')?.km ?? null;
  let startFrom = start != null ? 'reading' : null;
  if (start == null) {
    const prevEnd = db.prepare(`SELECT km FROM odometer WHERE year = ? AND kind = 'end'`).get(year - 1);
    if (prevEnd?.km != null) { start = prevEnd.km; startFrom = 'last year'; }
  }
  return {
    start, startFrom, startPhoto: Boolean(get('start')?.file),
    end: get('end')?.km ?? null, endPhoto: Boolean(get('end')?.file), endDate: get('end')?.taken_on ?? null,
    check: get('check')?.km ?? null, checkDate: get('check')?.taken_on ?? null
  };
}

function expensesFor(year, who = 'all') {
  return db.prepare(`SELECT * FROM expenses WHERE year = ? AND deleted_at IS NULL ORDER BY COALESCE(date, created_at) DESC, id DESC`).all(year)
    .filter((e) => who === 'all' || e.person === who);
}
const publicExpense = (e) => ({ ...e, hasFile: Boolean(e.file), file: undefined, claimable: claimable(e) });

function priorLeaseDeducted(year) {
  const s = getSetting('car');
  if (!s.leaseStart) return 0;
  const startY = Number(s.leaseStart.slice(0, 4));
  let total = 0;
  for (let y = startY; y < year; y++) {
    total += db.prepare(`SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE year = ? AND category='car' AND subtype='Lease' AND deleted_at IS NULL`).get(y).s;
  }
  return total;
}

async function reportText(year, mode, who) {
  const settings = allSettings();
  const expenses = expensesFor(year);
  const m = await yearMileage(year);
  if (mode === 't777') {
    const n = t777Numbers({ year, expenses, mileage: m, settings, priorLeaseDeducted: priorLeaseDeducted(year), taxRate: config.salesTaxRate });
    const driverName = settings.people.find((p) => p.id === settings.driver)?.name || settings.driver;
    return { text: buildT777({ year, driverName, n, mileage: m, settings }), numbers: n };
  }
  return { text: buildSummary({ year, people: settings.people, expenses: who === 'all' ? expenses : expenses.filter((e) => e.person === who), settings, mileage: m, trips: m.trips, odo: m.odo, who, timeZone: config.timezone }) };
}

// ---------- API ----------
const api = express.Router();

api.get('/health', (req, res) => res.json({ ok: true, version: config.version }));

api.get('/state', asyncH(async (req, res) => {
  const year = yearOf(req);
  const cy = currentYear();
  const yearsWithData = db.prepare(`SELECT DISTINCT year FROM expenses WHERE deleted_at IS NULL UNION SELECT year FROM odometer UNION SELECT CAST(substr(date,1,4) AS INTEGER) FROM days UNION SELECT CAST(substr(date,1,4) AS INTEGER) FROM trips`).all().map((r) => r.year);
  const years = [...new Set([cy, cy - 1, ...yearsWithData])].filter(Boolean).sort((a, b) => b - a);
  const expenses = expensesFor(year);
  const m = await yearMileage(year);
  res.json({
    year, currentYear: cy, today: today(), years,
    settings: allSettings(),
    categories: CATEGORIES, carTypes: CAR_TYPES, health: HEALTH,
    expenses: expenses.map(publicExpense),
    mileage: { businessKm: m.businessKm, totalKm: m.totalKm, totalIsFinal: m.totalIsFinal, pct: m.pct, odo: m.odo, daysLogged: m.daysLogged },
    trips: m.trips,
    places: db.prepare('SELECT * FROM places WHERE archived = 0 ORDER BY sort, id').all().map((p) => ({ ...p, work: Boolean(p.work) })),
    features: { receiptReading: receiptReaderReady(), receiptReader: receiptReaderName(), maps: mapProvider(), push: pushReady(), pushKey: config.vapidPublic },
    version: config.version
  });
}));

// Read a receipt before saving: returns fields to confirm plus a token for the file.
api.post('/receipts/read', upload.single('file'), asyncH(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Please choose a photo (JPEG/PNG) or a PDF.' });
  const token = path.basename(req.file.path);
  try {
    const fields = await readReceipt(req.file.path, req.file.mimetype);
    res.json({ token, fields });
  } catch (e) {
    console.warn('receipt read failed:', e.message);
    res.json({ token, fields: null, error: e.message });
  }
}));

function expenseFields(body, year) {
  const num = (v) => (v === '' || v == null ? null : round2(String(v).replace(/[^0-9.-]/g, '')));
  const cat = CATEGORIES[body.category] ? body.category : 'medical';
  return {
    year: Number(body.year) || year,
    date: /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : null,
    person: String(body.person || 'mom'),
    category: cat,
    subtype: cat === 'car' && CAR_TYPES.includes(body.subtype) ? body.subtype : null,
    vendor: (body.vendor || '').slice(0, 200) || null,
    detail: (body.detail || '').slice(0, 300) || null,
    amount: num(body.amount) ?? 0,
    tax: num(body.tax),
    insurance_paid: HEALTH.includes(cat) ? (num(body.insurance_paid) ?? 0) : 0,
    months_full: cat === 'tuition' ? (parseInt(body.months_full, 10) || null) : null,
    months_part: cat === 'tuition' ? (parseInt(body.months_part, 10) || null) : null,
    transfer_to: cat === 'tuition' ? (body.transfer_to || null) : null
  };
}

// Save an expense. Either JSON with an optional "token" from /receipts/read, or
// multipart with "data" (JSON) and "file" — the offline path, read here afterwards.
api.post('/expenses', upload.single('file'), asyncH(async (req, res) => {
  const body = req.file || req.body?.data ? JSON.parse(req.body.data || '{}') : req.body;
  if (body.client_id) {
    const dupe = db.prepare('SELECT * FROM expenses WHERE client_id = ?').get(body.client_id);
    if (dupe) { if (req.file) fs.rmSync(req.file.path, { force: true }); return res.json(publicExpense(dupe)); }
  }
  const f = expenseFields(body, currentYear());
  let file = null, mime = null, name = null;
  const tokenPath = incomingPath(body.token);
  if (req.file) { file = keepFile(req.file, f.year); mime = req.file.mimetype; name = req.file.originalname; }
  else if (tokenPath) { file = keepFile({ path: tokenPath }, f.year); mime = Object.keys(ALLOWED_MIME).find((k) => tokenPath.endsWith(ALLOWED_MIME[k])); name = body.file_name || null; }
  const readLater = Boolean(body.read_later && file);
  const info = db.prepare(`INSERT INTO expenses (year, date, person, category, subtype, vendor, detail, amount, tax, insurance_paid, months_full, months_part, transfer_to, file, file_mime, file_name, needs_review, read_status, client_id)
    VALUES (@year, @date, @person, @category, @subtype, @vendor, @detail, @amount, @tax, @insurance_paid, @months_full, @months_part, @transfer_to, @file, @file_mime, @file_name, @needs_review, @read_status, @client_id)`)
    .run({ ...f, file, file_mime: mime, file_name: name, needs_review: readLater ? 1 : 0, read_status: readLater ? 'pending' : null, client_id: body.client_id || null });
  const id = info.lastInsertRowid;
  if (readLater) fillFromReceipt(id).catch((e) => console.warn('background read failed:', e.message));
  res.json(publicExpense(db.prepare('SELECT * FROM expenses WHERE id = ?').get(id)));
}));

// Offline receipts: read after upload and fill only the blanks.
async function fillFromReceipt(id) {
  const e = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
  if (!e?.file || !receiptReaderReady()) { db.prepare(`UPDATE expenses SET read_status='failed' WHERE id=?`).run(id); return; }
  try {
    const r = await readReceipt(path.join(config.filesDir, e.file), e.file_mime);
    db.prepare(`UPDATE expenses SET vendor = COALESCE(vendor, @vendor), date = COALESCE(date, @date), amount = CASE WHEN amount = 0 THEN COALESCE(@total, 0) ELSE amount END,
      tax = COALESCE(tax, @tax), detail = COALESCE(detail, @detail), read_status = 'done', updated_at = datetime('now') WHERE id = @id`)
      .run({ id, vendor: r.vendor, date: r.date, total: r.total, tax: r.tax, detail: r.detail });
  } catch {
    db.prepare(`UPDATE expenses SET read_status='failed' WHERE id=?`).run(id);
  }
}

api.put('/expenses/:id', asyncH(async (req, res) => {
  const old = db.prepare('SELECT * FROM expenses WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
  if (!old) return res.status(404).json({ error: 'Not found' });
  const f = expenseFields({ ...old, ...req.body }, old.year);
  db.prepare(`UPDATE expenses SET year=@year, date=@date, person=@person, category=@category, subtype=@subtype, vendor=@vendor, detail=@detail, amount=@amount, tax=@tax,
    insurance_paid=@insurance_paid, months_full=@months_full, months_part=@months_part, transfer_to=@transfer_to, needs_review=0, updated_at=datetime('now') WHERE id=@id`).run({ ...f, id: old.id });
  res.json(publicExpense(db.prepare('SELECT * FROM expenses WHERE id = ?').get(old.id)));
}));

// Deleting keeps the record and file (hidden) so nothing is lost before the 6-year retention.
api.delete('/expenses/:id', (req, res) => {
  db.prepare(`UPDATE expenses SET deleted_at = datetime('now') WHERE id = ?`).run(req.params.id);
  res.json({ ok: true });
});

api.get('/expenses/:id/file', (req, res) => {
  const e = db.prepare('SELECT * FROM expenses WHERE id = ?').get(req.params.id);
  if (!e?.file) return res.status(404).end();
  res.type(e.file_mime || 'application/octet-stream');
  res.set('Cache-Control', 'private, max-age=86400');
  res.sendFile(path.join(config.filesDir, e.file));
});

// ---------- Odometer ----------
api.put('/odometer/:year/:kind', upload.single('photo'), (req, res) => {
  const year = Number(req.params.year), kind = req.params.kind;
  if (!['start', 'end', 'check'].includes(kind)) return res.status(400).json({ error: 'bad kind' });
  const body = req.file || req.body?.data ? JSON.parse(req.body.data || '{}') : req.body;
  const km = body.km === '' || body.km == null ? null : Math.round(Number(String(body.km).replace(/[^0-9.]/g, '')));
  const old = db.prepare('SELECT * FROM odometer WHERE year = ? AND kind = ?').get(year, kind);
  let file = old?.file ?? null, mime = old?.file_mime ?? null;
  if (req.file) { file = keepFile(req.file, year); mime = req.file.mimetype; }
  db.prepare(`INSERT INTO odometer (year, kind, km, taken_on, file, file_mime) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(year, kind) DO UPDATE SET km=excluded.km, taken_on=excluded.taken_on, file=excluded.file, file_mime=excluded.file_mime, updated_at=datetime('now')`)
    .run(year, kind, km, body.taken_on || today(), file, mime);
  // Dec 31 reading also becomes next year's Jan 1 reading, unless one was entered.
  if (kind === 'end' && km != null) {
    db.prepare(`INSERT INTO odometer (year, kind, km, taken_on, file, file_mime) VALUES (?, 'start', ?, ?, ?, ?) ON CONFLICT(year, kind) DO NOTHING`).run(year + 1, km, `${year + 1}-01-01`, file, mime);
  }
  res.json(odometerFor(year));
});
api.get('/odometer/:year/:kind/photo', (req, res) => {
  const r = db.prepare('SELECT * FROM odometer WHERE year = ? AND kind = ?').get(Number(req.params.year), req.params.kind);
  if (!r?.file) return res.status(404).end();
  res.type(r.file_mime); res.sendFile(path.join(config.filesDir, r.file));
});

// ---------- Places, days, legs, trips ----------
api.post('/places', asyncH(async (req, res) => {
  const { name, address, km_from_home, work } = req.body;
  if (!name) return res.status(400).json({ error: 'Name needed' });
  const g = await geocode(address);
  const info = db.prepare('INSERT INTO places (name, address, lat, lon, km_from_home, work, sort) VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort),0)+1 FROM places))')
    .run(name, address || null, g?.lat ?? null, g?.lon ?? null, km_from_home === '' || km_from_home == null ? null : Number(km_from_home), work ? 1 : 0);
  const id = info.lastInsertRowid;
  let found = null;
  if (km_from_home === '' || km_from_home == null) {
    db.prepare('DELETE FROM legs WHERE from_id = ? OR to_id = ?').run(String(id), String(id));
    const r = await legKm('home', id);
    if (r.source === 'map' || r.source === 'estimate') { found = r; db.prepare('UPDATE places SET km_from_home = ? WHERE id = ?').run(r.km, id); }
  } else setLegKm('home', id, Number(km_from_home));
  res.json({ ...db.prepare('SELECT * FROM places WHERE id = ?').get(id), found, geocoded: Boolean(g) });
}));
api.put('/places/:id', asyncH(async (req, res) => {
  const p = db.prepare('SELECT * FROM places WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).end();
  const n = { ...p, ...req.body };
  if (req.body.address !== undefined && req.body.address !== p.address) {
    const g = await geocode(n.address); n.lat = g?.lat ?? null; n.lon = g?.lon ?? null; forgetLegs(p.id);
  }
  db.prepare('UPDATE places SET name=?, address=?, lat=?, lon=?, km_from_home=?, work=? WHERE id=?').run(n.name, n.address, n.lat, n.lon, n.km_from_home, n.work ? 1 : 0, p.id);
  if (req.body.km_from_home != null && req.body.km_from_home !== '') { setLegKm('home', p.id, Number(req.body.km_from_home)); setLegKm(p.id, 'home', Number(req.body.km_from_home)); }
  res.json(db.prepare('SELECT * FROM places WHERE id = ?').get(p.id));
}));
// Removing a place hides it; past days that used it keep counting.
api.delete('/places/:id', (req, res) => { db.prepare('UPDATE places SET archived = 1 WHERE id = ?').run(req.params.id); res.json({ ok: true }); });

api.get('/days/:date', asyncH(async (req, res) => {
  const day = db.prepare('SELECT * FROM days WHERE date = ?').get(req.params.date) || { date: req.params.date, stops: '[]', end_home: 1 };
  res.json({ date: day.date, stops: JSON.parse(day.stops), endHome: Boolean(day.end_home), legs: await legsForDay(day) });
}));
api.put('/days/:date', asyncH(async (req, res) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(req.params.date)) return res.status(400).end();
  const stops = (req.body.stops || []).map(String).slice(0, 60);
  db.prepare(`INSERT INTO days (date, stops, end_home) VALUES (?, ?, ?) ON CONFLICT(date) DO UPDATE SET stops=excluded.stops, end_home=excluded.end_home, updated_at=datetime('now')`)
    .run(req.params.date, JSON.stringify(stops), req.body.endHome === false ? 0 : 1);
  const day = db.prepare('SELECT * FROM days WHERE date = ?').get(req.params.date);
  res.json({ date: day.date, stops, endHome: Boolean(day.end_home), legs: await legsForDay(day) });
}));
api.put('/legs', (req, res) => {
  const km = Number(req.body.km);
  if (!(km >= 0)) return res.status(400).json({ error: 'km needed' });
  setLegKm(req.body.from, req.body.to, km);
  res.json({ ok: true });
});
api.get('/days', (req, res) => {
  const year = yearOf(req);
  res.json(db.prepare(`SELECT date, stops FROM days WHERE date LIKE ? ORDER BY date DESC`).all(`${year}-%`).map((d) => ({ date: d.date, count: JSON.parse(d.stops).length })));
});

api.post('/trips', (req, res) => {
  const { date, name, reason, km, work } = req.body;
  if (!name || !(Number(km) > 0)) return res.status(400).json({ error: 'Add where to and the km' });
  const info = db.prepare('INSERT INTO trips (date, name, reason, km, work) VALUES (?, ?, ?, ?, ?)').run(date || today(), name, reason || null, Number(km), work ? 1 : 0);
  res.json(db.prepare('SELECT * FROM trips WHERE id = ?').get(info.lastInsertRowid));
});
api.put('/trips/:id', (req, res) => {
  const t = db.prepare('SELECT * FROM trips WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).end();
  const n = { ...t, ...req.body };
  db.prepare('UPDATE trips SET date=?, name=?, reason=?, km=?, work=? WHERE id=?').run(n.date, n.name, n.reason, Number(n.km), n.work ? 1 : 0, t.id);
  res.json(db.prepare('SELECT * FROM trips WHERE id = ?').get(t.id));
});
api.delete('/trips/:id', (req, res) => { db.prepare('DELETE FROM trips WHERE id = ?').run(req.params.id); res.json({ ok: true }); });

// ---------- Settings ----------
api.put('/settings', asyncH(async (req, res) => {
  for (const [k, v] of Object.entries(req.body || {})) {
    if (!SETTING_KEYS.includes(k)) continue;
    if (k === 'home') {
      const old = getSetting('home');
      if (v.address !== old.address) {
        const g = await geocode(v.address);
        v.lat = g?.lat ?? null; v.lon = g?.lon ?? null;
        db.prepare(`DELETE FROM legs WHERE (from_id='home' OR to_id='home') AND source != 'manual'`).run();
      }
    }
    if (['phone', 'allowance', 't2200'].includes(k)) setSetting(k, { ...getSetting(k), ...v });
    else setSetting(k, v);
  }
  res.json(allSettings());
}));

// ---------- Reports and export ----------
api.get('/report', asyncH(async (req, res) => {
  const r = await reportText(yearOf(req), req.query.mode === 't777' ? 't777' : 'summary', req.query.person || 'all');
  res.json(r);
}));

api.get('/export.zip', asyncH(async (req, res) => {
  const year = yearOf(req);
  const who = req.query.person || 'all';
  const people = getSetting('people');
  const nameOf = (id) => people.find((p) => p.id === id)?.name || id;
  const rows = expensesFor(year, who).filter((e) => e.file);
  const label = who === 'all' ? 'family' : nameOf(who).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  res.attachment(`receipts-${year}-${label}.zip`);
  const zip = new ZipArchive({ zlib: { level: 6 } });
  zip.on('error', (e) => res.destroy(e));
  zip.pipe(res);
  const safe = (s) => String(s || '').replace(/[^A-Za-z0-9 .-]+/g, '').trim().replace(/\s+/g, '-').slice(0, 40);
  const used = new Set();
  for (const e of rows) {
    const ext = path.extname(e.file);
    let base = `${safe(nameOf(e.person))}/${e.date || 'no-date'}_${safe(CATEGORIES[e.category]?.long)}_${safe(e.vendor) || 'receipt'}_${e.amount.toFixed(2)}`;
    let n = base, i = 2;
    while (used.has(n)) n = `${base}_${i++}`;
    used.add(n);
    zip.file(path.join(config.filesDir, e.file), { name: n + ext });
  }
  const summary = await reportText(year, 'summary', who);
  zip.append(summary.text, { name: `summary-${year}.txt` });
  if (who === 'all' || who === getSetting('driver')) {
    zip.append((await reportText(year, 't777')).text, { name: `T777-worksheet-${year}.txt` });
    const log = await driverLog(year);
    zip.append(driverLogText(log), { name: `driver-log-${year}.txt` });
    zip.append('\ufeff' + driverLogCsv(log), { name: `driver-log-${year}.csv` });
  }
  await zip.finalize();
}));

// ---------- Driver's log (mileage logbook) ----------
async function driverLog(year) {
  const settings = allSettings();
  const driverName = settings.people.find((p) => p.id === settings.driver)?.name || settings.driver;
  const days = db.prepare(`SELECT * FROM days WHERE date LIKE ? ORDER BY date`).all(`${year}-%`);
  const rows = [];
  for (const d of days) {
    for (const l of await legsForDay(d)) rows.push({ date: d.date, from: l.fromName, to: l.toName, purpose: l.work ? `Work: ${l.to === 'home' ? 'return home' : l.toName}` : 'Personal', km: l.km, work: l.work, kind: 'Daily stops' });
  }
  const trips = db.prepare(`SELECT * FROM trips WHERE date LIKE ? ORDER BY date`).all(`${year}-%`);
  for (const t of trips) rows.push({ date: t.date, from: 'Home', to: t.name, purpose: (t.work ? 'Work: ' : 'Personal: ') + (t.reason || t.name), km: t.km, work: Boolean(t.work), kind: 'Special trip (round trip)' });
  rows.sort((a, b) => a.date.localeCompare(b.date));
  const m = await yearMileage(year);
  return { year, driverName, car: settings.car, rows, m };
}

function driverLogText({ year, driverName, car, rows, m }) {
  const pad = (s, n) => (String(s) + ' '.repeat(n)).slice(0, n);
  const padL = (s, n) => (' '.repeat(n) + String(s)).slice(-n);
  const km = (n) => Math.round(n * 10) / 10;
  const L = [];
  L.push(`DRIVER'S LOG (MOTOR VEHICLE LOGBOOK): ${year}`);
  L.push(`Driver: ${driverName}`);
  L.push(`Vehicle: ${car.description || '[DESCRIBE CAR]'}${car.leaseStart ? ` (leased from ${car.leaseStart})` : ''}`);
  L.push(`Generated ${new Date().toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric', timeZone: config.timezone })}`);
  L.push('');
  L.push('ODOMETER');
  L.push(`  Jan 1, ${year}:   ${m.odo.start != null ? m.odo.start.toLocaleString('en-CA') + ' km' : '[ADD READING]'}`);
  L.push(`  Dec 31, ${year}:  ${m.odo.end != null ? m.odo.end.toLocaleString('en-CA') + ' km' : '[ADD READING]'}`);
  L.push(`  Total driven:     ${m.totalKm != null ? m.totalKm.toLocaleString('en-CA') + ' km' + (m.totalIsFinal ? '' : ' (so far)') : '[NEEDS BOTH READINGS]'}`);
  L.push('');
  L.push('DRIVING LOG');
  L.push(pad('Date', 11) + pad('From', 18) + pad('To', 18) + padL('Km', 7) + '  Use');
  let cur = '';
  for (const r of rows) {
    const note = r.kind.startsWith('Special') ? ` (round trip${r.purpose.replace(/^(Work|Personal): /, '') !== r.to ? ': ' + r.purpose.replace(/^(Work|Personal): /, '') : ''})` : '';
    L.push(pad(r.date === cur ? '' : r.date, 11) + pad(r.from, 17) + ' ' + pad(r.to, 17) + ' ' + padL(km(r.km), 7) + '  ' + (r.work ? 'Work' : 'Personal') + note);
    cur = r.date;
  }
  const work = rows.filter((x) => x.work).reduce((a, r) => a + r.km, 0);
  const pers = rows.filter((x) => !x.work).reduce((a, r) => a + r.km, 0);
  L.push('');
  L.push('SUMMARY');
  L.push(`  Work km logged:            ${km(work).toLocaleString('en-CA')}`);
  L.push(`  Personal km logged:        ${km(pers).toLocaleString('en-CA')}`);
  if (m.totalKm != null) L.push(`  Personal km not logged:    ${Math.max(0, km(m.totalKm - work - pers)).toLocaleString('en-CA')} (treated as personal)`);
  L.push(`  Work use:                  ${m.totalKm ? (m.pct * 100).toFixed(1) + '%' : '[NEEDS ODOMETER]'}`);
  L.push(`  Days with stops logged:    ${new Set(rows.filter((r) => r.kind === 'Daily stops').map((r) => r.date)).size}`);
  L.push('');
  L.push('Work km come from the daily stop log (each leg counted once, by');
  L.push('driving distance between saved places) and special work trips.');
  L.push('Anything not logged is counted as personal. Ask your accountant');
  L.push('whether the first drive from home each day counts as commuting.');
  return L.join('\n');
}

function driverLogCsv({ rows }) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const out = ['Date,From,To,Purpose,Km,Work or personal,Type'];
  for (const r of rows) out.push([r.date, r.from, r.to, r.purpose, Math.round(r.km * 10) / 10, r.work ? 'Work' : 'Personal', r.kind].map(q).join(','));
  return out.join('\r\n');
}

api.get('/driver-log.txt', asyncH(async (req, res) => {
  const log = await driverLog(yearOf(req));
  res.type('text/plain; charset=utf-8');
  if (req.query.download) res.attachment(`driver-log-${log.year}.txt`);
  res.send(driverLogText(log));
}));
api.get('/driver-log.csv', asyncH(async (req, res) => {
  const log = await driverLog(yearOf(req));
  res.type('text/csv; charset=utf-8').attachment(`driver-log-${log.year}.csv`).send('\ufeff' + driverLogCsv(log));
}));

// ---------- Push ----------
api.post('/push/subscribe', (req, res) => {
  if (!req.body?.endpoint) return res.status(400).end();
  saveSubscription(req.body, req.get('Tailscale-User-Login') || req.get('User-Agent')?.slice(0, 80));
  res.json({ ok: true });
});
api.post('/push/test', asyncH(async (req, res) => {
  res.json(await sendToAll({ title: 'Family Tax Tracker', body: 'Reminders are working. You will get the odometer reminder on Dec 31 at 8 p.m.', url: '/#mileage' }));
}));

app.use('/api', api);
app.use('/api', (err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: err.message || 'Server error' });
});

// ---------- App files ----------
const pub = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'public');
app.get('/sw.js', (req, res) => { res.set('Cache-Control', 'no-cache'); res.sendFile(path.join(pub, 'sw.js')); });
app.use(express.static(pub, { index: 'index.html', setHeaders: (res, p) => { if (p.endsWith('.html')) res.set('Cache-Control', 'no-cache'); } }));

// Photos read but never saved are cleared after two days.
function cleanIncoming() {
  const dir = path.join(config.filesDir, 'incoming');
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (Date.now() - fs.statSync(p).mtimeMs > 2 * 86400000) fs.rmSync(p, { force: true });
  }
}
setInterval(cleanIncoming, 6 * 3600 * 1000);

app.listen(config.port, config.host, () => {
  cleanIncoming();
  console.log(`Family Tax Tracker ${config.version} on http://${config.host}:${config.port} (data in ${config.dataDir})`);
  startReminders();
});
