// Pure tax calculations and plain-text reports. No database access here,
// so it can be tested on its own (see test/tax.test.js).

export const CATEGORIES = {
  car: { label: 'Car', long: 'Business car' },
  medical: { label: 'Medical', long: 'Medical & pharmacy' },
  dental: { label: 'Dental', long: 'Dental' },
  optometry: { label: 'Eyes', long: 'Optometry' },
  phone: { label: 'Phone', long: 'Work phone' },
  tuition: { label: 'Tuition', long: 'Tuition (T2202)' }
};
export const CAR_TYPES = ['Fuel', 'Maintenance', 'Lease', 'Insurance', 'Parking', 'Licence', 'Interest', 'Other'];
export const HEALTH = ['medical', 'dental', 'optometry'];

// CRA prescribed limits by the year the lease was signed (Dept. of Finance announcements).
// capCeiling = Class 10.1 capital cost ceiling; leaseMonthly = monthly lease limit (both before tax).
export const AUTO_LIMITS = {
  2022: { capCeiling: 34000, leaseMonthly: 900 },
  2023: { capCeiling: 36000, leaseMonthly: 950 },
  2024: { capCeiling: 37000, leaseMonthly: 1050 },
  2025: { capCeiling: 38000, leaseMonthly: 1050 },
  2026: { capCeiling: 39000, leaseMonthly: 1100 }
};
export function limitsFor(year) {
  const ys = Object.keys(AUTO_LIMITS).map(Number).sort((a, b) => a - b);
  const y = ys.filter((v) => v <= year).pop() ?? ys[0];
  return AUTO_LIMITS[y];
}

export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
export const money = (n) => (n < 0 ? '-' : '') + '$' + Math.abs(round2(n)).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export const num = (n) => round2(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export const kmf = (n) => Math.round(Number(n) || 0).toLocaleString('en-CA');
const pad = (s, n) => (String(s) + ' '.repeat(n)).slice(0, n);
const padL = (s, n) => (' '.repeat(n) + String(s)).slice(-n);

/** What actually counts for a receipt: health items subtract insurance repayment. */
export function claimable(e) {
  if (HEALTH.includes(e.category)) return round2(Math.max(0, (e.amount || 0) - (e.insurance_paid || 0)));
  return round2(e.amount || 0);
}

function daysBetween(a, b) {
  return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000);
}

/**
 * Eligible leasing cost for the year (CRA T4044, "Leasing costs" chart), simplified:
 * the lesser of A (lease paid this year), B (monthly limit test) and C (list price test).
 * priorLeaseDeducted = lease amounts claimed in earlier years for this lease.
 */
export function eligibleLease({ year, leasePaid, priorLeaseDeducted = 0, leaseStart, listPrice, taxRate = 0.13 }) {
  const A = round2(leasePaid);
  if (!A) return { amount: 0, A, B: null, C: null, note: 'No lease payments recorded.' };
  if (!leaseStart) return { amount: A, A, B: null, C: null, note: 'Add the lease start date in car setup to check the CRA limit.' };
  const start = new Date(leaseStart + 'T00:00:00');
  const lim = limitsFor(start.getFullYear());
  const days = Math.max(0, daysBetween(start, new Date(year, 11, 31)) + 1);
  const B = round2((lim.leaseMonthly * (1 + taxRate)) * days / 30 - priorLeaseDeducted);
  let C = null;
  if (listPrice) {
    const threshold = (lim.capCeiling / 0.85) * (1 + taxRate);
    C = round2((lim.capCeiling * (1 + taxRate) * A) / (0.85 * Math.max(listPrice * (1 + taxRate), threshold)));
  }
  const amount = round2(Math.max(0, Math.min(A, B, C ?? Infinity)));
  const note = amount < A ? 'Lease is above the CRA limit; claim is capped.' : 'Lease is under the CRA limit.';
  return { amount, A, B, C, note };
}

/** Sum work and personal km from daily routes (already turned into legs) and special trips. */
export function mileageTotals({ legs, trips, odoStart, odoEnd, odoCheck }) {
  const routeWork = legs.filter((l) => l.work).reduce((a, l) => a + l.km, 0);
  const routePers = legs.filter((l) => !l.work).reduce((a, l) => a + l.km, 0);
  const tripWork = trips.filter((t) => t.work).reduce((a, t) => a + t.km, 0);
  const tripPers = trips.filter((t) => !t.work).reduce((a, t) => a + t.km, 0);
  const businessKm = Math.round(routeWork + tripWork);
  const latest = odoEnd ?? odoCheck ?? null;
  const totalKm = odoStart != null && latest != null ? Math.max(0, latest - odoStart) : null;
  const pct = totalKm ? Math.min(1, businessKm / totalKm) : 0;
  return { businessKm, loggedPersonalKm: Math.round(routePers + tripPers), totalKm, totalIsFinal: odoEnd != null, pct };
}

export function t777Numbers({ year, expenses, mileage, settings, priorLeaseDeducted = 0, taxRate = 0.13 }) {
  const driver = settings.driver;
  const car = expenses.filter((e) => e.category === 'car' && e.person === driver);
  const sumType = (...types) => round2(car.filter((e) => types.includes(e.subtype || 'Other')).reduce((a, e) => a + (e.amount || 0), 0));
  const lease = eligibleLease({ year, leasePaid: sumType('Lease'), priorLeaseDeducted, leaseStart: settings.car?.leaseStart, listPrice: Number(settings.car?.listPrice) || null, taxRate });
  const v = {
    fuel: sumType('Fuel'), maint: sumType('Maintenance'), ins: sumType('Insurance'), lic: sumType('Licence'),
    int: sumType('Interest'), leasePaid: lease.A, lease: lease.amount, other: sumType('Other'), parking: sumType('Parking')
  };
  const vehicleTotal = round2(v.fuel + v.maint + v.ins + v.lic + v.int + v.lease + v.other);
  const share = mileage.pct;
  const vehicleClaim = round2(vehicleTotal * share);
  const phoneBills = round2(expenses.filter((e) => e.category === 'phone' && e.person === driver).reduce((a, e) => a + (e.amount || 0), 0));
  const phonePct = Number(settings.phone?.[year]?.pct ?? 0);
  const phoneClaim = round2(phoneBills * phonePct / 100);
  const total = round2(vehicleClaim + v.parking + phoneClaim);
  return { ...v, leaseNote: lease.note, vehicleTotal, share, vehicleClaim, phoneBills, phonePct, phoneClaim, total };
}

const shortDate = (d) => {
  if (!d) return '—';
  const dt = new Date(d + 'T00:00:00');
  return dt.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
};

export function buildSummary({ year, people, expenses, settings, mileage, trips, odo, who = 'all', generated = new Date(), timeZone = 'America/Toronto' }) {
  const L = [];
  const nameOf = (id) => people.find((p) => p.id === id)?.name || id;
  L.push(`FAMILY TAX TRACKER: ${year} SUMMARY`);
  L.push(`Generated ${generated.toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric', timeZone })}`);
  L.push('');
  const list = who === 'all' ? people : people.filter((p) => p.id === who);
  for (const p of list) {
    const mine = expenses.filter((e) => e.person === p.id);
    L.push(`== ${p.name.toUpperCase()} ==`);
    if (!mine.length && p.id !== settings.driver) { L.push('  No expenses recorded.'); L.push(''); continue; }
    for (const k of Object.keys(CATEGORIES)) {
      const rows = mine.filter((e) => e.category === k).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
      if (!rows.length) continue;
      L.push(CATEGORIES[k].long);
      for (const e of rows) {
        const label = (e.vendor || 'Receipt') + (k === 'car' && e.subtype ? ` (${e.subtype})` : '');
        L.push('  ' + pad(shortDate(e.date), 8) + pad(label, 26) + padL(money(e.amount), 11));
        if (HEALTH.includes(k) && e.insurance_paid) L.push('  ' + pad('', 8) + pad('  less insurance paid back', 26) + padL('-' + money(e.insurance_paid), 11));
      }
      const gross = rows.reduce((a, e) => a + (e.amount || 0), 0);
      const net = rows.reduce((a, e) => a + claimable(e), 0);
      L.push('  ' + pad(HEALTH.includes(k) ? 'Subtotal you paid' : 'Subtotal', 34) + padL(money(net), 11));
      if (HEALTH.includes(k) && net !== gross) L.push(`  (receipts ${money(gross)}, insurance paid back ${money(gross - net)})`);
      if (k === 'phone') {
        const pct = Number(settings.phone?.[year]?.pct ?? 0);
        L.push('  ' + pad(`Work share claimed (${pct}%)`, 34) + padL(money(net * pct / 100), 11));
      }
      if (k === 'tuition') {
        const full = rows.reduce((a, e) => a + (e.months_full || 0), 0);
        const part = rows.reduce((a, e) => a + (e.months_part || 0), 0);
        L.push(`  Months full-time: ${full}${part ? `, part-time: ${part}` : ''}`);
        const to = rows.find((e) => e.transfer_to)?.transfer_to;
        L.push(`  Unused credit (max $5,000) to: ${to ? nameOf(to) : 'not chosen'}, or carry forward.`);
      }
    }
    if (p.id === settings.driver) {
      L.push('Vehicle use');
      L.push('  Odometer Jan 1         ' + (odo.start != null ? kmf(odo.start) + ' km' : '[ADD READING]'));
      L.push('  Odometer Dec 31        ' + (odo.end != null ? kmf(odo.end) + ' km' : '[ADD READING]'));
      L.push('  Total driven           ' + (mileage.totalKm != null ? kmf(mileage.totalKm) + ' km' + (mileage.totalIsFinal ? '' : ' (so far)') : '[NEEDS READINGS]'));
      L.push('  Work driven            ' + kmf(mileage.businessKm) + ' km');
      L.push('  Work use               ' + (mileage.totalKm ? (mileage.pct * 100).toFixed(1) + '%' : '—'));
      const wt = trips.filter((t) => t.work);
      if (wt.length) {
        L.push('Special work trips');
        for (const t of wt) L.push('  ' + pad(shortDate(t.date), 8) + pad(t.name, 26) + padL(kmf(t.km) + ' km', 11));
      }
    }
    L.push('');
  }
  L.push('Review with your accountant before filing.');
  return L.join('\n');
}

export function buildT777({ year, driverName, n, mileage, settings }) {
  const L = [];
  const row = (label, val) => L.push(pad(label, 32) + padL(val, 14));
  L.push(`FORM T777 WORKSHEET: ${year}`);
  L.push('Statement of Employment Expenses');
  L.push(`Employee: ${driverName}`);
  L.push(`T2200 signed by employer: ${settings.t2200?.[year] ? 'on file' : '[GET FROM EMPLOYER]'}`);
  L.push(`Car allowance from employer: ${settings.allowance?.[year] || '[ENTER FROM ANNUAL SUMMARY]'}`);
  L.push('');
  L.push('MOTOR VEHICLE EXPENSES');
  row('Km driven for employment', kmf(mileage.businessKm));
  row('Total km driven in the year', mileage.totalKm != null ? kmf(mileage.totalKm) : '[ODOMETER]');
  row('Employment-use share', (n.share * 100).toFixed(2) + '%');
  L.push('');
  row('Fuel and electricity', num(n.fuel));
  row('Maintenance and repairs', num(n.maint));
  row('Insurance', num(n.ins));
  row('Licence and registration', num(n.lic));
  row('Interest', num(n.int));
  row('Leasing (eligible amount)', num(n.lease));
  if (n.leasePaid !== n.lease) L.push(`  (paid ${money(n.leasePaid)}; capped by CRA limit)`);
  row('Other', num(n.other));
  row('Total vehicle expenses', num(n.vehicleTotal));
  row('Employment part of total', num(n.vehicleClaim));
  L.push('');
  L.push('OTHER EXPENSES');
  row('Parking for work', num(n.parking));
  row(`Cell phone plan, ${n.phonePct}% work`, num(n.phoneClaim));
  L.push(`  (of ${money(n.phoneBills)} in bills; no phone purchase)`);
  L.push('');
  row('TOTAL EMPLOYMENT EXPENSES', num(n.total));
  L.push('Enter on line 22900 of the return.');
  L.push('');
  L.push(n.leaseNote);
  if (!mileage.totalIsFinal) L.push('Dec 31 odometer not entered yet, so totals are not final.');
  L.push('Km from the Jan 1 and Dec 31 odometer readings and the');
  L.push('daily stop log. Receipts are kept in the app.');
  L.push('Check against the official CRA form and your accountant.');
  return L.join('\n');
}
