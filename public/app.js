// Family Tax Tracker front end. Plain JavaScript, no build step.
import { outbox } from './outbox.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => (n < 0 ? '-' : '') + '$' + Math.abs(Number(n) || 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const kmf = (n) => Math.round(Number(n) || 0).toLocaleString('en-CA');
const shortDate = (d) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }) : 'No date');
const longDate = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' });
const toNum = (v) => (v === '' || v == null ? null : Number(String(v).replace(/[^0-9.-]/g, '')) || 0);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
const ICON_CAM = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>';
const CHEV = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#9AA19A" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

const S = {
  tab: (location.hash || '#home').slice(1).split('?')[0] || 'home',
  year: null, data: null, yearMenu: false,
  pFilter: 'all', cFilter: 'all', rFilter: 'all', rMode: 'summary',
  cap: null, day: null, dayDate: null, sheet: null, report: null, queued: 0
};

// ---------- API ----------
async function api(method, url, body) {
  const opt = { method, headers: {} };
  if (body instanceof FormData) opt.body = body;
  else if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; }
  const r = await fetch('/api' + url, opt);
  const j = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (!r.ok) throw Object.assign(new Error(j?.error || `Server said ${r.status}`), { status: r.status });
  return j;
}
/** Writes that should survive no signal: try now, else keep in the outbox. */
async function send(method, url, body, label) {
  try { return await api(method, url, body); }
  catch (e) {
    if (e.status) throw e; // real server error, not a lost connection
    await outbox.add({ method, url, body, label });
    S.queued = await outbox.count();
    toast('No connection. Saved on the phone and will upload later.');
    return { queued: true };
  }
}
async function flushOutbox() {
  const sent = await outbox.flush((m, u, b) => api(m, u, b));
  S.queued = await outbox.count();
  if (sent) { toast(`${sent} saved item${sent > 1 ? 's' : ''} uploaded`); await load(); }
  else render();
}

async function load() {
  const y = S.year ? `?year=${S.year}` : '';
  try {
    S.data = await api('GET', '/state' + y);
    localStorage.setItem('state-' + S.data.year, JSON.stringify(S.data));
    if (!S.year) localStorage.setItem('state-current', JSON.stringify(S.data));
  } catch {
    const cached = localStorage.getItem(S.year ? 'state-' + S.year : 'state-current');
    if (cached) { S.data = JSON.parse(cached); S.offline = true; }
  }
  if (S.data) S.year = S.data.year;
  S.queued = await outbox.count();
  render();
}

// ---------- Helpers ----------
let toastT;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2600);
}
const people = () => S.data?.settings.people || [];
const nameOf = (id) => people().find((p) => p.id === id)?.name || id;
const driver = () => S.data?.settings.driver || 'mom';
const cats = () => S.data?.categories || {};
const isCurrent = () => S.data && S.data.year === S.data.currentYear;
const defaultDate = () => {
  const t = S.data.today;
  return isCurrent() ? t : `${S.data.year}${t.slice(4)}`.replace(/-02-29$/, '-02-28');
};
const claim = (e) => e.claimable ?? e.amount;

function expenseRow(e) {
  const c = cats()[e.category] || {};
  const sub = e.read_status === 'pending' ? 'Reading…' : e.needs_review ? 'Check the details' : (e.detail || c.long || '');
  return `<button class="item" data-act="openReceipt" data-arg="${e.id}">
    <span class="tag c-${e.category}">${esc(c.label)}</span>
    <span class="mid"><span class="name">${esc(e.vendor || 'Receipt')}</span>
    <span class="small muted">${esc(sub)}</span>
    <span class="tiny muted">For ${esc(nameOf(e.person))} · ${shortDate(e.date)}</span></span>
    <span class="b">${money(claim(e))}</span>${CHEV}</button>`;
}

// ---------- Render ----------
const TITLES = { home: 'Family Tax Tracker', expenses: 'Expenses', capture: 'Add receipt', mileage: 'Car mileage', report: 'Year-end report' };

function render() {
  if (!S.data) { $('#main').innerHTML = '<div class="empty">Can\'t reach the server. Check that Tailscale is on, then pull to refresh.</div>'; return; }
  const d = S.data;
  $('#yearLabel').textContent = `${d.year} tax year`;
  $('#title').textContent = S.tab === 'mileage' ? `${nameOf(driver())}'s car` : TITLES[S.tab];
  for (const t of ['home', 'expenses', 'capture', 'mileage', 'report']) $('#nav-' + t).classList.toggle('on', S.tab === t);
  $('#banner').innerHTML = d.year !== d.currentYear
    ? `<div class="banner"><span>${d.year > d.currentYear ? `You are in ${d.year}. New receipts and trips go into ${d.year}.` : `You are fixing ${d.year}. New receipts go into ${d.year}.`}</span><button data-act="backToCurrent">Back to ${d.currentYear}</button></div>` : '';
  $('#yearMenu').innerHTML = S.yearMenu ? `<div class="menu">${[d.currentYear + 1, ...d.years].filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => b - a).map((y) => `
    <button data-act="pickYear" data-arg="${y}" class="${y === d.year ? 'on' : ''}"><span class="b" style="font-size:16px">${y}${y === d.currentYear ? ' (this year)' : ''}</span>
    <span class="tiny muted">${y > d.currentYear ? 'Starts Jan 1' : y === d.currentYear ? 'Open' : 'Filed? You can still fix it'}</span></button>`).join('')}</div>` : '';
  const main = $('#main');
  main.innerHTML = { home: viewHome, expenses: viewExpenses, capture: viewCapture, mileage: viewMileage, report: viewReport }[S.tab]();
  renderSheet();
}

function viewHome() {
  const d = S.data;
  const exp = d.expenses;
  const total = exp.reduce((a, e) => a + claim(e), 0);
  const review = exp.filter((e) => e.needs_review);
  const m = d.mileage;
  const pct = Math.round((m.pct || 0) * 100);
  const sync = S.queued ? `<button class="pill warn" data-act="flush"><span class="dot"></span>${S.queued} item${S.queued > 1 ? 's' : ''} waiting to upload</button>`
    : S.offline ? '<span class="pill warn"><span class="dot"></span>Offline: showing saved data</span>'
    : '<span class="pill"><span class="dot"></span>All receipts uploaded</span>';
  return `<div class="col" style="gap:14px">${sync}
  <button class="hero" data-act="tab" data-arg="capture"><span class="ic">${ICON_CAM}</span><span><div class="t">Snap a receipt</div><div class="s">Photo or PDF. We read it, you confirm.</div></span></button>
  ${review.length ? `<div class="card flush"><div style="padding:12px 16px 4px" class="b">Check these (${review.length})</div>${review.map(expenseRow).join('')}</div>` : ''}
  <div class="card"><div class="row"><span class="b">Claimable so far</span><span class="big">${money(total)}</span></div>
    <div class="grid2">${people().map((p) => { const mine = exp.filter((e) => e.person === p.id); return `<div class="tile"><div class="small muted">${esc(p.name)}</div><div class="v">${money(mine.reduce((a, e) => a + claim(e), 0))}</div><div class="tiny muted">${mine.length} receipt${mine.length === 1 ? '' : 's'}</div></div>`; }).join('')}</div></div>
  <button class="card" data-act="tab" data-arg="mileage" style="flex-direction:row;align-items:center;gap:14px;border:0;text-align:left">
    <div style="flex:1"><div class="b">${esc(nameOf(driver()))}'s car: work use</div>
    <div class="small muted">${m.totalKm ? `${kmf(m.businessKm)} of ${kmf(m.totalKm)} km ${m.totalIsFinal ? 'for the year' : 'so far'}` : `${kmf(m.businessKm)} work km logged. Add odometer readings for the %.`}</div>
    <div class="bar"><div style="width:${pct}%"></div></div></div><div style="font-size:24px;font-weight:700;color:var(--orange-d)">${m.totalKm ? pct + '%' : '—'}</div></button>
  <div class="row" style="padding:4px 4px 0"><span class="b">Recent</span><button class="link" data-act="tab" data-arg="expenses">See all</button></div>
  <div class="card flush">${exp.slice(0, 4).map(expenseRow).join('') || '<div class="empty">No receipts yet for this year.</div>'}</div></div>`;
}

function viewExpenses() {
  const list = S.data.expenses.filter((e) => (S.pFilter === 'all' || e.person === S.pFilter) && (S.cFilter === 'all' || e.category === S.cFilter));
  const t = list.reduce((a, e) => a + claim(e), 0);
  return `<div class="col">
  <div class="chips">${[{ id: 'all', name: 'All' }, ...people()].map((p) => `<button class="chip ${S.pFilter === p.id ? 'on' : ''}" data-act="pFilter" data-arg="${p.id}">${esc(p.name)}</button>`).join('')}</div>
  <div class="chips">${[['all', 'All types'], ...Object.entries(cats()).map(([k, c]) => [k, c.long])].map(([k, l]) => `<button class="chip sq ${S.cFilter === k ? 'on' : ''}" data-act="cFilter" data-arg="${k}">${esc(l)}</button>`).join('')}</div>
  <div class="card" style="flex-direction:row;justify-content:space-between;align-items:baseline;padding:14px 16px"><span class="muted small">${list.length} receipt${list.length === 1 ? '' : 's'}</span><span class="big">${money(t)}</span></div>
  <div class="card flush">${list.map(expenseRow).join('') || '<div class="empty">Nothing here yet.</div>'}</div></div>`;
}

// ---------- Capture ----------
function newDraft() {
  return { id: null, token: null, file: null, fileName: null, previewUrl: null, vendor: '', date: defaultDate(), amount: '', tax: '', category: 'car', subtype: 'Fuel', person: driver(), insurance_paid: '', detail: '', months_full: '', months_part: '', transfer_to: '', readLater: false, readError: null };
}
function viewCapture() {
  const c = S.cap || (S.cap = { step: 'pick', draft: newDraft() });
  if (c.step === 'reading') return `<div class="card" style="align-items:center;padding:36px 20px"><div class="spinner"></div><div class="b" style="font-size:17px">Reading receipt…</div><div class="small muted">Finding the store, date, total and tax</div></div>`;
  if (c.step === 'confirm') return viewConfirm(c.draft);
  return `<div class="col">
  <p class="muted" style="margin:0">Fuel, lease, repairs, pharmacy, dental, eye care, phone bills, tuition slips: any receipt works.</p>
  <label class="drop"><input type="file" accept="image/*" capture="environment" data-file="camera">${ICON_CAM.replace(/26/g, '44')}<span class="t">Take a photo</span><span class="small muted">Opens the phone camera</span></label>
  <div class="grid2"><label class="btn center" style="display:flex;align-items:center;justify-content:center"><input type="file" accept="image/*" data-file="photo">Choose photo</label>
  <label class="btn center" style="display:flex;align-items:center;justify-content:center"><input type="file" accept="application/pdf" data-file="pdf">Upload PDF</label></div>
  <div class="note small" style="display:flex;gap:10px;align-items:center;background:#fff;color:#3F464C">No connection? Snap anyway. Receipts are kept on the phone and upload when Tailscale reconnects.</div>
  <button class="link" data-act="manualEntry">Enter without a receipt</button></div>`;
}

function viewConfirm(d) {
  const health = S.data.health.includes(d.category);
  const yearOfDate = d.date ? Number(d.date.slice(0, 4)) : S.data.year;
  const phonePct = S.data.settings.phone?.[S.data.year]?.pct ?? 0;
  const paid = Math.max(0, (toNum(d.amount) || 0) - (toNum(d.insurance_paid) || 0));
  return `<div class="col">
  ${d.readLater ? '<div class="note warn">No connection, so it will be read when the phone is back online. Fill in what you know, or just pick the category and person.</div>'
    : d.readError ? `<div class="note warn">${esc(d.readError)}</div>`
    : d.token ? '<div class="note">Here is what we read. Fix anything that looks wrong, then save.</div>' : ''}
  ${d.previewUrl ? `<div class="rcimg" style="max-height:200px"><img src="${d.previewUrl}" alt="Receipt"></div>` : ''}
  <div class="form">
    <label class="f"><span>Store</span><input data-d="vendor" value="${esc(d.vendor)}" placeholder="Name"></label>
    <label class="f"><span>Date</span><input data-d="date" type="date" value="${esc(d.date)}"></label>
    <label class="f"><span>Total</span><input data-d="amount" inputmode="decimal" value="${esc(d.amount)}" placeholder="0.00" style="font-weight:600"></label>
    <label class="f"><span>Tax included</span><input data-d="tax" inputmode="decimal" value="${esc(d.tax)}" placeholder="0.00"></label>
    <label class="f"><span>Note</span><input data-d="detail" value="${esc(d.detail)}" placeholder="e.g. Fuel, 52 L"></label>
  </div>
  ${yearOfDate !== S.data.year ? `<div class="note warn small">This receipt is dated ${yearOfDate}, but it will be saved in the ${S.data.year} tax year you have open.</div>` : ''}
  <div class="sec">Category</div>
  <div class="grid2">${Object.entries(cats()).map(([k, c]) => `<button class="pick ${d.category === k ? 'on' : ''}" data-act="dCat" data-arg="${k}">${esc(c.long)}</button>`).join('')}</div>
  ${d.category === 'car' ? `<div class="chips">${S.data.carTypes.map((t) => `<button class="pick sm ${d.subtype === t ? 'on' : ''}" data-act="dType" data-arg="${t}">${t}</button>`).join('')}</div>` : ''}
  ${health ? `<div class="form"><label class="f"><span>Paid back by insurance</span><input data-d="insurance_paid" inputmode="decimal" value="${esc(d.insurance_paid)}" placeholder="0.00"></label>
    <div class="f"><span class="b" style="color:var(--ink)">You paid (claimable)</span><span class="b" style="color:var(--teal)">${money(paid)}</span></div></div>
    <div class="tiny muted" style="padding:0 4px">Not paid back yet? Leave it blank and add the amount when the claim statement comes.</div>` : ''}
  ${d.category === 'phone' ? `<button class="btn" data-act="openPhone" style="display:flex;justify-content:space-between;align-items:center;font-size:14px"><span>Work share: <b>${phonePct}%</b> of each bill</span><span class="b" style="color:var(--teal)">Change</span></button>` : ''}
  ${d.category === 'tuition' ? `<div class="note yellow small">Upload the T2202 slip as a PDF from the school's student portal. It is usually ready by the end of February.</div>
    <div class="form"><label class="f"><span>Months full-time</span><input data-d="months_full" inputmode="numeric" value="${esc(d.months_full)}"></label>
    <label class="f"><span>Months part-time</span><input data-d="months_part" inputmode="numeric" value="${esc(d.months_part)}"></label></div>` : ''}
  <div class="sec">Who was it for?</div>
  <div class="grid4">${people().map((p) => `<button class="pick ${d.person === p.id ? 'on' : ''}" style="min-height:44px;font-size:14px" data-act="dPerson" data-arg="${p.id}">${esc(p.name)}</button>`).join('')}</div>
  <div style="display:grid;grid-template-columns:1fr 2fr;gap:10px;margin-top:4px">
    <button class="btn" data-act="${d.id ? 'cancelEdit' : 'resetCapture'}">${d.id ? 'Cancel' : 'Retake'}</button>
    <button class="btn primary" data-act="saveCapture">${d.id ? 'Save changes' : 'Save receipt'}</button></div></div>`;
}

// Shrink big photos before upload (keeps reading fast and storage small).
async function prepareImage(file) {
  if (!file.type.startsWith('image/') || file.size < 600 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2200 / Math.max(bmp.width, bmp.height));
    const cv = document.createElement('canvas');
    cv.width = Math.round(bmp.width * scale); cv.height = Math.round(bmp.height * scale);
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.85));
    return blob ? new File([blob], (file.name || 'receipt').replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
  } catch { return file; }
}

async function onFile(input) {
  const raw = input.files?.[0];
  if (!raw) return;
  const purpose = input.dataset.file;
  if (purpose?.startsWith('odo-')) return saveOdometerPhoto(purpose.slice(4), raw);
  const file = await prepareImage(raw);
  const d = newDraft();
  d.file = file; d.fileName = raw.name;
  if (file.type.startsWith('image/')) d.previewUrl = URL.createObjectURL(file);
  S.cap = { step: 'reading', draft: d };
  render();
  const fd = new FormData(); fd.append('file', file, file.name || 'receipt');
  try {
    const r = await api('POST', '/receipts/read', fd);
    d.token = r.token;
    if (r.fields) applyRead(d, r.fields); else d.readError = r.error || 'Could not read it. Please type the details.';
  } catch (e) {
    if (e.status) d.readError = e.message; else d.readLater = true;
  }
  S.cap.step = 'confirm';
  render();
}
function applyRead(d, f) {
  if (f.vendor) d.vendor = f.vendor;
  if (f.date && /^\d{4}-\d{2}-\d{2}$/.test(f.date)) d.date = f.date;
  if (f.total != null) d.amount = f.total.toFixed(2);
  if (f.tax != null) d.tax = f.tax.toFixed(2);
  if (f.detail) d.detail = f.detail;
  if (f.category && f.category !== 'unknown') {
    d.category = f.category;
    if (f.category === 'car') { d.subtype = f.car_type || 'Other'; d.person = driver(); }
    if (f.category === 'phone') d.person = driver();
  }
  if (f.months_full_time) d.months_full = String(f.months_full_time);
  if (f.months_part_time) d.months_part = String(f.months_part_time);
}

async function saveCapture() {
  const d = S.cap.draft;
  const body = {
    year: S.data.year, date: d.date, person: d.person, category: d.category, subtype: d.subtype, vendor: d.vendor, detail: d.detail,
    amount: d.amount, tax: d.tax, insurance_paid: d.insurance_paid, months_full: d.months_full, months_part: d.months_part, transfer_to: d.transfer_to
  };
  if (!d.readLater && !(toNum(d.amount) > 0)) return toast('Add the total first');
  if (d.id) {
    await send('PUT', `/expenses/${d.id}`, body, 'Edit');
  } else if (d.token) {
    await send('POST', '/expenses', { ...body, token: d.token, file_name: d.fileName, client_id: uid() }, 'Receipt');
  } else if (d.file) {
    const fd = new FormData();
    fd.append('data', JSON.stringify({ ...body, read_later: true, client_id: uid() }));
    fd.append('file', d.file, d.file.name || 'receipt');
    await send('POST', '/expenses', fd, 'Receipt');
  } else {
    await send('POST', '/expenses', { ...body, client_id: uid() }, 'Expense');
  }
  if (d.previewUrl) URL.revokeObjectURL(d.previewUrl);
  const who = nameOf(d.person), where = cats()[d.category]?.long;
  S.cap = null; S.tab = 'expenses'; S.pFilter = 'all'; S.cFilter = 'all';
  history.replaceState(null, '', '#expenses');
  await load();
  $('#main').scrollTop = 0;
  toast(`Saved for ${who} under ${where}`);
}

// ---------- Mileage ----------
async function loadDay(date) {
  S.dayDate = date;
  try { S.day = await api('GET', `/days/${date}`); }
  catch { S.day = S.day?.date === date ? S.day : { date, stops: [], endHome: true, legs: [], offline: true }; }
  render();
}
async function saveDay(stops, endHome) {
  const date = S.dayDate;
  S.day = { ...S.day, stops, endHome };
  render();
  const r = await send('PUT', `/days/${date}`, { stops, endHome }, 'Stops');
  if (!r.queued) { S.day = r; await load(); }
}

function viewMileage() {
  const d = S.data, o = d.mileage.odo, y = d.year;
  if (!S.dayDate || S.dayDate.slice(0, 4) !== String(y)) { const dd = defaultDate(); S.dayDate = dd; loadDay(dd); }
  const day = S.day && S.day.date === S.dayDate ? S.day : { stops: [], legs: [], endHome: true };
  const placeById = new Map(d.places.map((p) => [String(p.id), p]));
  const work = day.legs.filter((l) => l.work).reduce((a, l) => a + l.km, 0);
  const pers = day.legs.filter((l) => !l.work).reduce((a, l) => a + l.km, 0);
  const remOn = d.settings.remindersOn;
  const pushOn = localStorage.getItem('pushOn') === '1' && Notification?.permission === 'granted';
  const endDue = o.end == null;
  return `<div class="col" style="gap:14px">
  <div class="card"><div class="b">Odometer</div>
    <div class="grid2">
      <button class="odo ${o.start == null ? 'due' : ''}" data-act="odo" data-arg="start"><div class="tiny muted">Jan 1, 12:00 a.m.</div><div class="v">${o.start != null ? kmf(o.start) + ' km' : 'Add reading'}</div><div class="tiny" style="color:var(--teal)">${o.startFrom === 'last year' ? 'From Dec 31 reading' : o.startPhoto ? 'Photo saved' : o.start != null ? 'Saved' : ''}</div></button>
      <button class="odo ${endDue ? 'due' : ''}" data-act="odo" data-arg="end"><div class="tiny muted">Dec 31, 11:59 p.m.</div><div class="v" style="${endDue ? 'color:var(--orange-d)' : ''}">${o.end != null ? kmf(o.end) + ' km' : 'Add reading'}</div><div class="tiny" style="color:${endDue ? 'var(--orange-d)' : 'var(--teal)'}">${o.end != null ? (o.endPhoto ? 'Photo saved' : 'Saved') : y < d.currentYear ? 'Missing' : `Reminder set for Dec 31`}</div></button>
    </div>
    ${o.end == null ? `<button class="link" style="text-align:left" data-act="odo" data-arg="check">${o.check != null ? `Current reading ${kmf(o.check)} km on ${shortDate(o.checkDate)}. Update` : 'Add a current reading to see the work % so far'}</button>` : ''}
    <button class="btn" data-act="toggleRemind" style="display:flex;align-items:center;gap:12px;text-align:left;min-height:56px">
      <span style="flex:1;display:flex;flex-direction:column"><span class="b" style="font-size:14px">Odometer reminders</span><span class="tiny muted">Dec 31 at 8 p.m., again Jan 1 at 9 a.m. if missed</span></span>
      <span class="switch ${remOn ? 'on' : ''}"></span></button>
    ${remOn && !pushOn ? '<button class="btn outline" data-act="enablePush">Turn on notifications on this phone</button>' : ''}
    ${remOn && pushOn ? '<button class="link" data-act="testPush">Send a test notification</button>' : ''}
  </div>
  <div class="card">
    <div class="row"><span class="b">Stops <span class="small muted" style="font-weight:400">· ${longDate(S.dayDate)}</span></span><button class="link" data-act="openPlaces">Edit places</button></div>
    <label class="f" style="border:0;min-height:40px"><span>Day</span><input type="date" data-act-change="pickDay" value="${S.dayDate}" min="${y}-01-01" max="${y}-12-31"></label>
    <div class="small muted">Tap places in the order she drove to them. The app adds up each leg, so no stop counts twice.${day.offline ? ' (Offline: changes save when back online.)' : ''}</div>
    <div class="grid2">${d.places.map((p) => {
      const idx = day.stops.map(String).lastIndexOf(String(p.id));
      const on = idx >= 0;
      return `<button class="place ${on ? 'on' : ''} ${p.work ? 'work' : 'pers'}" data-act="addStop" data-arg="${p.id}"><span class="n">${esc(p.name)}</span><span class="s">${on ? `Stop ${idx + 1} · ` : ''}${p.work ? 'Work' : 'Personal'}${p.km_from_home != null ? ` · ${kmf(p.km_from_home)} km from home` : ''}</span></button>`;
    }).join('')}<button class="place add" data-act="addPlace">+ Add a place</button></div>
    <div class="legs">${day.legs.map((l, i) => `<button class="leg" data-act="editLeg" data-arg="${i}"><span class="d ${l.work ? 'w' : ''}"></span><span class="mid"><span class="b" style="font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(l.fromName)} → ${esc(l.toName)}</span><span class="tiny muted">${l.work ? 'Work' : 'Personal'}${l.source === 'estimate' ? ' · estimate, tap to fix' : ''}</span></span><span class="b">${l.km} km</span></button>`).join('')
      || '<div class="small muted" style="padding:10px 0">No stops yet. Tap a place above to start.</div>'}
      <div style="display:flex;gap:8px;padding-top:8px;flex-wrap:wrap">
        <button class="chip sq" data-act="undoStop" ${day.stops.length ? '' : 'disabled'}>Undo last stop</button>
        <button class="chip sq" data-act="toggleEndHome">${day.endHome ? 'Not back home yet' : 'Add drive home'}</button></div></div>
    <div class="grid2"><div class="tile" style="background:var(--teal-l)"><div class="tiny" style="color:var(--teal-d)">Work this day</div><div class="v" style="color:var(--teal-d)">${kmf(work)} km</div></div>
      <div class="tile"><div class="tiny muted">Personal this day</div><div class="v">${kmf(pers)} km</div></div></div>
    <div class="tiny muted">Missed some days? Change the day above and tap that day's stops. ${d.mileage.daysLogged} day${d.mileage.daysLogged === 1 ? '' : 's'} logged in ${y}.</div>
  </div>
  <div class="card" style="gap:4px"><div class="row" style="align-items:center"><span class="b">Special trips</span><button class="link" data-act="addTrip">+ Add trip</button></div>
    ${d.trips.map((t) => `<button class="item" style="padding:10px 0" data-act="editTrip" data-arg="${t.id}"><span class="mid"><span class="name">${esc(t.name)}</span><span class="small muted">${shortDate(t.date)} · ${kmf(t.km)} km round trip</span>${t.reason ? `<span class="tiny muted">${esc(t.reason)}</span>` : ''}</span>
      <span class="tag" style="width:auto;padding:4px 10px;${t.work ? 'background:var(--teal-l);color:var(--teal-d)' : 'background:#EFEFEA;color:#3F464C'}">${t.work ? 'Work' : 'Personal'}</span></button>`).join('') || '<div class="small muted" style="padding:8px 0">One-off drives like an event downtown go here.</div>'}
  </div>
  <div class="small muted center">Work km this year: <b>${kmf(d.mileage.businessKm)}</b>${d.mileage.totalKm ? ` of ${kmf(d.mileage.totalKm)} (${Math.round(d.mileage.pct * 100)}%)` : ''}</div>
  ${driverLogButtons(y)}
  </div>`;
}

async function saveOdometerPhoto(kind, raw) {
  const file = await prepareImage(raw);
  S.sheet = { ...S.sheet, photo: file, photoUrl: URL.createObjectURL(file) };
  renderSheet();
}

function driverLogButtons(y) {
  return `<div class="card" style="gap:8px"><span class="b">Driver's log for ${y}</span><span class="tiny muted">The mileage logbook for the accountant or CRA: each day's drives with date, from, to and km, marked work or personal, plus the Jan 1 and Dec 31 odometer readings and the work %.</span>
    <div class="grid2"><a class="btn outline" style="text-decoration:none;font-size:15px" href="/api/driver-log.txt?year=${y}&download=1" download>Text (.txt)</a>
    <a class="btn outline" style="text-decoration:none;font-size:15px" href="/api/driver-log.csv?year=${y}" download>Spreadsheet (.csv)</a></div></div>`;
}

// ---------- Report ----------
async function loadReport() {
  const q = `?year=${S.data.year}&mode=${S.rMode}&person=${S.rFilter}`;
  try { S.report = { key: q, ...(await api('GET', '/report' + q)) }; }
  catch { S.report = { key: q, text: 'The report needs a connection to the server.' }; }
  render();
}
function viewReport() {
  const d = S.data, q = `?year=${d.year}&mode=${S.rMode}&person=${S.rFilter}`;
  if (S.report?.key !== q) { if (!S.reportLoading) { S.reportLoading = true; loadReport().finally(() => { S.reportLoading = false; }); } }
  const t777 = S.rMode === 't777';
  const s = d.settings, y = d.year;
  const n = S.report?.numbers;
  const count = d.expenses.filter((e) => e.hasFile && (S.rFilter === 'all' || e.person === S.rFilter)).length;
  return `<div class="col">
  <div class="seg"><button class="${t777 ? '' : 'on'}" data-act="rMode" data-arg="summary">Family summary</button><button class="${t777 ? 'on' : ''}" data-act="rMode" data-arg="t777">${esc(nameOf(driver()))}'s T777</button></div>
  <p class="muted small" style="margin:0">${t777 ? 'Her employment expenses, laid out like the T777 so you can copy the numbers into tax software.' : 'Plain text you can edit, copy into tax software or email to the accountant.'}</p>
  ${t777 ? `<div class="note small" style="display:flex;flex-direction:column;gap:6px">
      <button class="btn" data-act="toggleT2200" style="min-height:44px;display:flex;align-items:center;justify-content:space-between;font-size:14px"><span>T2200 from employer on file for ${y}</span><span class="switch ${s.t2200?.[y] ? 'on' : ''}"></span></button>
      <span>Car allowance from work: <b>${esc(s.allowance?.[y] || 'not entered')}</b>. The accountant decides how it affects the claim. <button class="link" style="min-height:0" data-act="editAllowance">Edit</button></span>
      <span>${n ? esc(n.leaseNote) : ''} <button class="link" style="min-height:0" data-act="openCar">Car setup</button></span></div>
    <button class="btn" data-act="openPhone" style="display:flex;align-items:center;gap:12px;text-align:left;min-height:56px"><span style="flex:1;display:flex;flex-direction:column"><span class="b" style="font-size:14px">Phone work share: ${s.phone?.[y]?.pct ?? 0}%</span><span class="tiny muted">${esc(s.phone?.[y]?.basis || 'Set how much of her phone plan is for work')}</span></span><span class="b" style="color:var(--teal);font-size:14px">Change</span></button>`
    : `<div class="chips">${[{ id: 'all', name: 'All' }, ...people()].map((p) => `<button class="chip ${S.rFilter === p.id ? 'on' : ''}" data-act="rFilter" data-arg="${p.id}">${esc(p.name)}</button>`).join('')}</div>
    <a class="btn outline" style="text-decoration:none" href="/api/export.zip?year=${y}&person=${S.rFilter}" download>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>Download ${count} receipt${count === 1 ? '' : 's'} (.zip)</a>`}
  ${t777 ? driverLogButtons(y) : ''}
  <textarea class="report" id="reportText" spellcheck="false" aria-label="Report text">${esc(S.report?.key === q ? S.report.text : 'Loading…')}</textarea>
  <div class="grid2"><button class="btn primary" data-act="copyReport">Copy text</button><button class="btn" data-act="shareReport">Share…</button></div>
  <button class="link" data-act="openSettings">Family and app settings</button>
  <p class="center tiny muted" style="margin:0">Family Tax Tracker · Version ${esc(d.version)}</p></div>`;
}

// ---------- Sheets ----------
function sheetFrame(title, body, { save = false, cancel = 'Cancel' } = {}) {
  return `<div class="shade" data-act="shadeClick"><div class="sheet" role="dialog" aria-label="${esc(title)}"><div class="grab"></div>
  <div class="sheet-head"><button data-act="closeSheet">${cancel}</button><span class="t">${esc(title)}</span>${save ? '<button class="save" data-act="sheetSave">Save</button>' : '<span style="width:44px"></span>'}</div>${body}</div></div>`;
}
const fld = (label, key, val, attrs = '') => `<label class="f"><span>${label}</span><input data-s="${key}" value="${esc(val ?? '')}" ${attrs}></label>`;
const fldStack = (label, key, val, attrs = '') => `<label class="f stack"><span class="small">${label}</span><input data-s="${key}" value="${esc(val ?? '')}" ${attrs}></label>`;

function renderSheet() {
  const sh = S.sheet, el = $('#sheet');
  if (!sh) { el.innerHTML = ''; return; }
  const d = S.data, y = d.year;
  const wp = (w) => `<div class="grid2"><button class="pick ${w ? 'on' : ''}" data-act="sWork" data-arg="1">Work</button><button class="pick ${!w ? 'on' : ''}" data-act="sWork" data-arg="0">Personal</button></div>`;
  let html = '';
  if (sh.type === 'receipt') {
    const e = d.expenses.find((x) => x.id === sh.id);
    if (!e) { S.sheet = null; el.innerHTML = ''; return; }
    const c = cats()[e.category];
    const fileUrl = `/api/expenses/${e.id}/file`;
    html = sheetFrame('Receipt', `
      ${e.hasFile ? (e.file_mime === 'application/pdf'
        ? `<a class="btn outline" style="text-decoration:none" href="${fileUrl}" target="_blank" rel="noopener">Open the PDF</a>`
        : `<div class="rcimg"><a href="${fileUrl}" target="_blank" rel="noopener"><img src="${fileUrl}" alt="Receipt photo"></a></div><div class="tiny muted center">Tap the photo to open it full size and zoom.</div>`)
        : '<div class="note small">No photo saved for this one.</div>'}
      <div class="form">
        <div class="f"><span>Store</span><b>${esc(e.vendor || '—')}</b></div>
        <div class="f"><span>Date</span><b>${e.date ? shortDate(e.date) + ', ' + e.date.slice(0, 4) : 'No date'}</b></div>
        <div class="f"><span>For</span><b>${esc(nameOf(e.person))}</b></div>
        <div class="f"><span>Category</span><b>${esc(c?.long)}${e.subtype ? ' · ' + esc(e.subtype) : ''}</b></div>
        ${e.detail ? `<div class="f"><span>Note</span><b>${esc(e.detail)}</b></div>` : ''}
        <div class="f"><span>Total</span><b>${money(e.amount)}</b></div>
        ${e.tax != null ? `<div class="f"><span>Tax included</span><b>${money(e.tax)}</b></div>` : ''}
        ${d.health.includes(e.category) ? `<div class="f"><span>Insurance paid back</span><b>${money(e.insurance_paid)}</b></div><div class="f"><span>Claimable</span><b style="color:var(--teal)">${money(e.claimable)}</b></div>` : ''}
        ${e.category === 'tuition' ? `<div class="f"><span>Months full-time</span><b>${e.months_full ?? '—'}</b></div>` : ''}
      </div>
      ${e.category === 'tuition' ? `<div class="card" style="gap:8px"><span class="b" style="font-size:14px">Transfer unused credit to</span><span class="tiny muted">Up to $5,000 of tuition a year, after what the student needs on their own return. The rest carries forward.</span>
        <div class="grid2">${people().filter((p) => p.id !== e.person).slice(0, 4).map((p) => `<button class="pick ${e.transfer_to === p.id ? 'on' : ''}" data-act="transferTo" data-arg="${p.id}">${esc(p.name)}</button>`).join('')}</div></div>` : ''}
      <div class="grid2"><button class="btn" data-act="editReceipt">Edit details</button>${e.hasFile ? '<button class="btn" data-act="shareReceipt">Share or save</button>' : '<span></span>'}</div>
      <button class="btn danger" data-act="deleteReceipt">Delete</button>`, { cancel: 'Done' });
  } else if (sh.type === 'phone') {
    const p = d.settings.phone?.[y] || {};
    const pct = sh.pct ?? p.pct ?? 0;
    const bills = d.expenses.filter((e) => e.category === 'phone' && e.person === driver()).reduce((a, e) => a + e.amount, 0);
    html = sheetFrame('Phone work share', `<p class="small muted" style="margin:0">The part of ${esc(nameOf(driver()))}'s phone plan used for work in ${y}. It applies to every phone bill this year.</p>
      <div class="card" style="flex-direction:row;align-items:center;justify-content:space-between">
        <button class="btn" style="width:56px;height:56px;border-radius:28px;font-size:26px;padding:0" data-act="pct" data-arg="-5" aria-label="Lower by 5 percent">−</button>
        <span style="font-size:44px;font-weight:700">${pct}%</span>
        <button class="btn" style="width:56px;height:56px;border-radius:28px;font-size:26px;padding:0" data-act="pct" data-arg="5" aria-label="Raise by 5 percent">+</button></div>
      <div class="grid5">${[25, 40, 50, 60, 75].map((v) => `<button class="pick ${pct === v ? 'on' : ''}" style="min-height:44px;font-size:14px" data-act="pctSet" data-arg="${v}">${v}%</button>`).join('')}</div>
      <div class="form">${fldStack('How you worked it out (for your records)', 'basis', sh.basis ?? p.basis, 'placeholder="e.g. Checked Oct and Nov bills"')}</div>
      <div class="note small">Bills so far this year: ${money(bills)}. Claimed: ${money(bills * pct / 100)}.</div>
      <div class="tiny muted">Her T2200 must say she has to pay for her own phone. The phone itself and connection fees aren't claimable.</div>`, { save: true });
  } else if (sh.type === 'odo') {
    const o = d.mileage.odo;
    const label = { start: `Jan 1, ${y} reading`, end: `Dec 31, ${y} reading`, check: 'Current reading' }[sh.kind];
    const cur = sh.kind === 'start' ? (o.startFrom === 'reading' ? o.start : '') : sh.kind === 'end' ? o.end : o.check;
    html = sheetFrame('Odometer', `<p class="small muted" style="margin:0">${label}. Take a photo of the dashboard as proof, then type the km.</p>
      ${sh.photoUrl ? `<div class="rcimg" style="max-height:220px"><img src="${sh.photoUrl}" alt="Odometer photo"></div>` : ''}
      <label class="btn outline"><input type="file" accept="image/*" capture="environment" data-file="odo-${sh.kind}">${sh.photoUrl ? 'Retake photo' : 'Take odometer photo'}</label>
      <div class="form">${fld('Odometer (km)', 'km', sh.km ?? cur ?? '', 'inputmode="numeric" placeholder="e.g. 60,840" style="font-weight:600"')}</div>
      ${sh.kind === 'end' ? `<div class="tiny muted">This also becomes the Jan 1, ${y + 1} reading.</div>` : ''}`, { save: true });
  } else if (sh.type === 'place') {
    html = sheetFrame(sh.id ? 'Edit place' : 'New place', `<p class="small muted" style="margin:0">A place she drives to often. It becomes a button under Stops.</p>
      <div class="form">${fldStack('Name', 'name', sh.name, 'placeholder="e.g. The Hub"')}${fldStack('Address', 'address', sh.address, 'placeholder="Street and city"')}
      ${fld('Km from home', 'km', sh.km, `inputmode="decimal" placeholder="${d.features.maps !== 'none' ? 'looked up' : '0'}"`)}</div>
      <div class="note small">${d.features.maps !== 'none' ? 'Leave the km blank and the app looks up the driving distance from the address. Type over it if her usual route is different.' : 'Type the one-way km from home (from Google Maps). Distances between places are estimated until a map service is set up.'}</div>
      ${wp(sh.work)}${sh.id ? '<button class="btn danger" data-act="removePlace">Remove this place</button>' : ''}`, { save: true });
  } else if (sh.type === 'places') {
    const h = d.settings.home;
    html = sheetFrame('My places', `<div class="card flush">
      <div class="item" style="background:#F7FAF9"><span class="mid"><span class="name b">Home</span><span class="small muted">${esc(h.address || 'Not set yet')} · start and end of each day</span></span><button class="link" data-act="editHome">Edit</button></div>
      ${d.places.map((p) => `<button class="item" data-act="editPlace" data-arg="${p.id}"><span class="mid"><span class="name">${esc(p.name)}</span><span class="small muted">${p.work ? 'Work' : 'Personal'}${p.km_from_home != null ? ` · ${kmf(p.km_from_home)} km one way` : ''}${p.address ? ' · ' + esc(p.address) : ''}</span></span>${CHEV}</button>`).join('')}</div>
      <button class="btn primary" data-act="addPlace">+ Add a place</button>`, { cancel: 'Done' });
  } else if (sh.type === 'home') {
    html = sheetFrame('Home address', `<div class="form">${fldStack('Address', 'address', sh.address ?? d.settings.home.address, 'placeholder="Street, city, postal code"')}</div>
      <div class="tiny muted">Entered once. Every day starts and ends here. It stays on your server.</div>`, { save: true });
  } else if (sh.type === 'leg') {
    const l = S.day.legs[sh.index];
    html = sheetFrame('Fix this leg', `<p class="small muted" style="margin:0">${esc(l.fromName)} → ${esc(l.toName)}. Fix the km once and the app remembers it for this pair of places.</p>
      <div class="form">${fld('Km', 'km', sh.km ?? l.km, 'inputmode="decimal" style="font-weight:600"')}</div>`, { save: true });
  } else if (sh.type === 'trip') {
    html = sheetFrame('Special trip', `<p class="small muted" style="margin:0">For one-off drives outside the usual places, like an event downtown.</p>
      <div class="form">${fldStack('Where to', 'name', sh.name, 'placeholder="e.g. MTCC, Toronto"')}${fldStack('Reason', 'reason', sh.reason, 'placeholder="e.g. Work event, all day"')}
      <label class="f"><span>Date</span><input type="date" data-s="date" value="${esc(sh.date)}"></label>${fld('Round trip (km)', 'km', sh.km, 'inputmode="decimal" placeholder="0" style="font-weight:600"')}</div>
      <div class="tiny muted">Type the km from a map, or use odometer readings before and after.</div>
      <div class="grid2">${fld('Odometer before', 'before', sh.before, 'inputmode="numeric"')}${fld('After', 'after', sh.after, 'inputmode="numeric"')}</div>
      ${wp(sh.work)}
      ${sh.id ? '<button class="btn danger" data-act="deleteTrip">Delete trip</button>' : `<button class="btn" data-act="toggleSaveAsPlace" style="display:flex;align-items:center;gap:12px;font-size:14px"><span class="switch ${sh.savePlace ? 'on' : ''}"></span>Also add to my regular places</button>`}`, { save: true });
  } else if (sh.type === 'car') {
    const c = d.settings.car;
    html = sheetFrame('Car setup', `<p class="small muted" style="margin:0">Saved once. Used for the CRA lease limit on the T777.</p>
      <div class="form">${fldStack('Car', 'description', sh.description ?? c.description, 'placeholder="e.g. 2025 Honda CR-V"')}${fld('List price (MSRP)', 'listPrice', sh.listPrice ?? c.listPrice, 'inputmode="decimal" placeholder="$"')}
      <label class="f"><span>Lease start</span><input type="date" data-s="leaseStart" value="${esc(sh.leaseStart ?? c.leaseStart)}"></label>${fld('Monthly payment', 'monthlyLease', sh.monthlyLease ?? c.monthlyLease, 'inputmode="decimal" placeholder="$"')}</div>`, { save: true });
  } else if (sh.type === 'allowance') {
    html = sheetFrame('Car allowance', `<div class="form">${fldStack(`Allowance for ${y} (from her annual summary)`, 'text', sh.text ?? d.settings.allowance?.[y], 'placeholder="e.g. $3,600, taxable on T4"')}</div>`, { save: true });
  } else if (sh.type === 'settings') {
    const ps = sh.people || people();
    html = sheetFrame('Settings', `<div class="sec">Family names</div><div class="form">${ps.map((p, i) => fld(['Mom', 'Dad', 'Daughter', 'Son'][i] || 'Person', 'p' + i, p.name)).join('')}</div>
      <div class="sec">Whose car and T777</div><div class="grid4">${ps.map((p) => `<button class="pick ${(sh.driver ?? driver()) === p.id ? 'on' : ''}" style="min-height:44px;font-size:14px" data-act="setDriver" data-arg="${p.id}">${esc(p.name)}</button>`).join('')}</div>
      <div class="note small">Receipt reading: ${d.features.receiptReading ? 'on (' + d.features.receiptReader + ')' : 'off (install tesseract-ocr on the server)'}<br>Map distances: ${d.features.maps === 'none' ? 'off (km typed in by hand)' : d.features.maps}<br>Push reminders: ${d.features.push ? 'ready' : 'off (VAPID keys missing on the server)'}</div>`, { save: true });
  }
  el.innerHTML = html;
}

function readSheetInputs() {
  for (const inp of document.querySelectorAll('#sheet [data-s]')) S.sheet[inp.dataset.s] = inp.value;
}

async function sheetSave() {
  readSheetInputs();
  const sh = S.sheet, y = S.data.year;
  try {
    if (sh.type === 'phone') {
      await send('PUT', '/settings', { phone: { [y]: { pct: sh.pct ?? S.data.settings.phone?.[y]?.pct ?? 0, basis: sh.basis || '' } } }, 'Phone share');
    } else if (sh.type === 'odo') {
      if (toNum(sh.km) == null && !sh.photo) return toast('Type the km or take a photo');
      const fd = new FormData();
      fd.append('data', JSON.stringify({ km: sh.km, taken_on: sh.kind === 'end' && S.data.today.slice(5) === '01-01' ? `${y}-12-31` : S.data.today }));
      if (sh.photo) fd.append('photo', sh.photo, 'odometer.jpg');
      await send('PUT', `/odometer/${y}/${sh.kind}`, fd, 'Odometer');
    } else if (sh.type === 'place') {
      if (!sh.name) return toast('Add a name first');
      const body = { name: sh.name, address: sh.address, km_from_home: sh.km === '' || sh.km == null ? null : toNum(sh.km), work: sh.work };
      const r = sh.id ? await api('PUT', `/places/${sh.id}`, body) : await api('POST', '/places', body);
      if (r.found) toast(`Found on the map: about ${kmf(r.found.km)} km from home`);
      else if (!sh.id) toast(`${sh.name} added to your places`);
      S.sheet = sh.fromList ? { type: 'places' } : null;
      S.day = null; await load(); if (S.dayDate) loadDay(S.dayDate);
      return;
    } else if (sh.type === 'home') {
      await api('PUT', '/settings', { home: { address: sh.address } });
      S.sheet = { type: 'places' }; S.day = null; await load(); if (S.dayDate) loadDay(S.dayDate); return;
    } else if (sh.type === 'leg') {
      const l = S.day.legs[sh.index];
      await api('PUT', '/legs', { from: l.from, to: l.to, km: toNum(sh.km) });
      S.sheet = null; await loadDay(S.dayDate); await load(); return;
    } else if (sh.type === 'trip') {
      let km = toNum(sh.km);
      if (!km && toNum(sh.after) > toNum(sh.before)) km = toNum(sh.after) - toNum(sh.before);
      if (!sh.name || !km) return toast('Add where to and the km first');
      const body = { name: sh.name, reason: sh.reason, date: sh.date, km, work: sh.work };
      if (sh.id) await send('PUT', `/trips/${sh.id}`, body, 'Trip');
      else {
        await send('POST', '/trips', body, 'Trip');
        if (sh.savePlace) await send('POST', '/places', { name: sh.name, km_from_home: Math.round(km / 2), work: sh.work }, 'Place');
      }
      toast(sh.savePlace ? 'Trip saved and added to your places' : 'Trip saved');
    } else if (sh.type === 'car') {
      await api('PUT', '/settings', { car: { description: sh.description, listPrice: toNum(sh.listPrice), leaseStart: sh.leaseStart, monthlyLease: toNum(sh.monthlyLease) } });
    } else if (sh.type === 'allowance') {
      await api('PUT', '/settings', { allowance: { [y]: sh.text } });
    } else if (sh.type === 'settings') {
      const ps = (sh.people || people()).map((p, i) => ({ ...p, name: (sh['p' + i] || p.name).trim() || p.name }));
      await api('PUT', '/settings', { people: ps, driver: sh.driver ?? driver() });
    }
  } catch (e) { return toast(e.message); }
  S.sheet = null; S.report = null;
  await load();
}

// ---------- Push ----------
function b64ToBytes(b64) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
async function enablePush() {
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (isIOS && !standalone) return toast('On iPhone: tap Share, then "Add to Home Screen", open the app from there and try again.');
  if (!('Notification' in window) || !('PushManager' in window)) return toast('This browser can\'t do notifications.');
  if (!S.data.features.push) return toast('Reminders aren\'t set up on the server yet.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return toast('Notifications were not allowed. You can allow them in the phone settings.');
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(S.data.features.pushKey) });
  await api('POST', '/push/subscribe', sub.toJSON());
  localStorage.setItem('pushOn', '1');
  toast('Notifications are on for this phone');
  render();
}

// ---------- Actions ----------
const A = {
  tab: (t) => { S.tab = t; S.yearMenu = false; if (t === 'capture' && S.cap?.step !== 'confirm') S.cap = null; history.replaceState(null, '', '#' + t); render(); $('#main').scrollTop = 0; },
  toggleYears: () => { S.yearMenu = !S.yearMenu; render(); },
  pickYear: async (y) => { S.year = Number(y); S.yearMenu = false; S.report = null; S.day = null; S.dayDate = null; await load(); toast('Switched to ' + y); },
  backToCurrent: async () => { S.year = S.data.currentYear; S.report = null; S.day = null; S.dayDate = null; await load(); },
  flush: () => flushOutbox(),
  pFilter: (v) => { S.pFilter = v; render(); },
  cFilter: (v) => { S.cFilter = v; render(); },
  rFilter: (v) => { S.rFilter = v; render(); },
  rMode: (v) => { S.rMode = v; render(); },
  openReceipt: (id) => { S.sheet = { type: 'receipt', id: Number(id) }; renderSheet(); },
  closeSheet: () => { S.sheet = S.sheet?.fromList ? { type: 'places' } : null; renderSheet(); },
  shadeClick: (_, ev) => { if (ev.target.classList.contains('shade')) A.closeSheet(); },
  sheetSave: () => sheetSave(),
  manualEntry: () => { S.cap = { step: 'confirm', draft: newDraft() }; render(); },
  resetCapture: () => { S.cap = null; render(); },
  cancelEdit: () => { S.cap = null; A.tab('expenses'); },
  dCat: (k) => { const d = S.cap.draft; d.category = k; if (k === 'car' || k === 'phone') d.person = driver(); if (k === 'car' && !d.subtype) d.subtype = 'Fuel'; render(); },
  dType: (t) => { S.cap.draft.subtype = t; render(); },
  dPerson: (p) => { S.cap.draft.person = p; render(); },
  saveCapture: () => saveCapture(),
  editReceipt: () => {
    const e = S.data.expenses.find((x) => x.id === S.sheet.id);
    S.sheet = null;
    const d = { ...newDraft(), ...e, id: e.id, amount: e.amount?.toFixed(2), tax: e.tax != null ? e.tax.toFixed(2) : '', insurance_paid: e.insurance_paid ? e.insurance_paid.toFixed(2) : '', date: e.date || '', vendor: e.vendor || '', detail: e.detail || '', subtype: e.subtype || 'Fuel', months_full: e.months_full ?? '', months_part: e.months_part ?? '' };
    S.cap = { step: 'confirm', draft: d }; S.tab = 'capture'; render();
  },
  shareReceipt: async () => {
    const e = S.data.expenses.find((x) => x.id === S.sheet.id);
    try {
      const blob = await (await fetch(`/api/expenses/${e.id}/file`)).blob();
      const f = new File([blob], `${e.date || 'receipt'}-${(e.vendor || 'receipt').replace(/[^A-Za-z0-9]+/g, '-')}.${blob.type === 'application/pdf' ? 'pdf' : 'jpg'}`, { type: blob.type });
      if (navigator.canShare?.({ files: [f] })) await navigator.share({ files: [f], title: e.vendor || 'Receipt' });
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); }
    } catch (err) { if (err.name !== 'AbortError') toast('Could not share it'); }
  },
  deleteReceipt: async () => {
    if (!S.sheet.confirmDelete) { S.sheet.confirmDelete = true; toast('Tap Delete again to remove it'); return; }
    await send('DELETE', `/expenses/${S.sheet.id}`, undefined, 'Delete'); S.sheet = null; await load(); toast('Receipt removed');
  },
  transferTo: async (p) => { await api('PUT', `/expenses/${S.sheet.id}`, { transfer_to: p }); await load(); },
  openPhone: () => { S.sheet = { type: 'phone' }; renderSheet(); },
  pct: (dv) => { readSheetInputs(); const cur = S.sheet.pct ?? S.data.settings.phone?.[S.data.year]?.pct ?? 0; S.sheet.pct = Math.max(0, Math.min(100, cur + Number(dv))); renderSheet(); },
  pctSet: (v) => { readSheetInputs(); S.sheet.pct = Number(v); renderSheet(); },
  odo: (kind) => { S.sheet = { type: 'odo', kind }; renderSheet(); },
  toggleRemind: async () => { await api('PUT', '/settings', { remindersOn: !S.data.settings.remindersOn }); await load(); },
  enablePush: () => enablePush().catch((e) => toast(e.message)),
  testPush: async () => { const r = await api('POST', '/push/test'); toast(r.sent ? 'Test sent. It should pop up in a few seconds.' : 'Nothing was sent. Turn notifications on again.'); },
  addStop: (id) => { const day = S.day || { stops: [], endHome: true }; saveDay([...day.stops, String(id)], day.endHome); },
  undoStop: () => saveDay(S.day.stops.slice(0, -1), S.day.endHome),
  toggleEndHome: () => saveDay(S.day.stops, !S.day.endHome),
  pickDay: (_, ev) => { if (ev.target.value) loadDay(ev.target.value); },
  editLeg: (i) => { S.sheet = { type: 'leg', index: Number(i) }; renderSheet(); },
  openPlaces: () => { S.sheet = { type: 'places' }; renderSheet(); },
  addPlace: () => { S.sheet = { type: 'place', work: true, fromList: S.sheet?.type === 'places' }; renderSheet(); },
  editPlace: (id) => { const p = S.data.places.find((x) => String(x.id) === String(id)); S.sheet = { type: 'place', id: p.id, name: p.name, address: p.address, km: p.km_from_home ?? '', work: p.work, fromList: true }; renderSheet(); },
  removePlace: async () => { await api('DELETE', `/places/${S.sheet.id}`); S.sheet = { type: 'places' }; await load(); },
  editHome: () => { S.sheet = { type: 'home', fromList: true }; renderSheet(); },
  sWork: (v) => { readSheetInputs(); S.sheet.work = v === '1'; renderSheet(); },
  addTrip: () => { S.sheet = { type: 'trip', work: true, date: defaultDate() }; renderSheet(); },
  editTrip: (id) => { const t = S.data.trips.find((x) => String(x.id) === String(id)); S.sheet = { type: 'trip', ...t, work: Boolean(t.work) }; renderSheet(); },
  deleteTrip: async () => { await send('DELETE', `/trips/${S.sheet.id}`, undefined, 'Delete trip'); S.sheet = null; await load(); },
  toggleSaveAsPlace: () => { readSheetInputs(); S.sheet.savePlace = !S.sheet.savePlace; renderSheet(); },
  openCar: () => { S.sheet = { type: 'car' }; renderSheet(); },
  editAllowance: () => { S.sheet = { type: 'allowance' }; renderSheet(); },
  toggleT2200: async () => { const y = S.data.year; await api('PUT', '/settings', { t2200: { [y]: !S.data.settings.t2200?.[y] } }); S.report = null; await load(); },
  openSettings: () => { S.sheet = { type: 'settings' }; renderSheet(); },
  setDriver: (id) => { readSheetInputs(); S.sheet.driver = id; renderSheet(); },
  copyReport: async () => { try { await navigator.clipboard.writeText($('#reportText').value); toast('Report copied'); } catch { $('#reportText').select(); toast('Select all and copy'); } },
  shareReport: async () => {
    const text = $('#reportText').value;
    if (navigator.share) { try { await navigator.share({ title: `Tax report ${S.data.year}`, text }); } catch {} }
    else A.copyReport();
  }
};

// Remember what was typed in the capture form between re-renders.
document.addEventListener('input', (ev) => {
  const k = ev.target.dataset?.d;
  if (k && S.cap?.draft) { S.cap.draft[k] = ev.target.value; if (k === 'amount' || k === 'insurance_paid' || k === 'date') debounceRender(); }
});
let rT; const debounceRender = () => { clearTimeout(rT); rT = setTimeout(() => { const a = document.activeElement; const k = a?.dataset?.d; const pos = a?.selectionStart; render(); if (k) { const n = document.querySelector(`[data-d="${k}"]`); n?.focus(); try { n?.setSelectionRange(pos, pos); } catch {} } }, 700); };
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el) { if (S.yearMenu && !ev.target.closest('.menu')) { S.yearMenu = false; render(); } return; }
  const fn = A[el.dataset.act];
  if (fn) { const r = fn(el.dataset.arg, ev); if (r?.catch) r.catch((e) => toast(e.message)); }
});
document.addEventListener('change', (ev) => {
  if (ev.target.matches('input[type=file]')) onFile(ev.target).catch((e) => toast(e.message));
  const a = ev.target.dataset?.actChange;
  if (a) A[a](null, ev);
});
window.addEventListener('online', () => flushOutbox());
window.addEventListener('hashchange', () => { const t = location.hash.slice(1); if (TITLES[t] && t !== S.tab) A.tab(t); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { flushOutbox(); if (S.data && S.data.today !== new Date().toLocaleDateString('en-CA')) load(); } });
setInterval(() => { if (S.queued) flushOutbox(); }, 30000);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
load().then(() => flushOutbox());
