// Free, on-server receipt reading with Tesseract (same approach as TripJournal).
// Turns the photo or PDF into text, then picks out store, date, total and tax.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const run = promisify(execFile);

let available = null;
export async function tesseractAvailable() {
  if (available === null) {
    try { await run('tesseract', ['--version']); available = true; } catch { available = false; }
  }
  return available;
}

async function imageText(file) {
  const { stdout } = await run('tesseract', [file, 'stdout', '--psm', '4', '-l', 'eng'], { maxBuffer: 10 * 1024 * 1024, timeout: 60000 });
  return stdout;
}

async function pdfText(file) {
  try {
    const { stdout } = await run('pdftotext', ['-layout', '-l', '3', file, '-'], { maxBuffer: 10 * 1024 * 1024, timeout: 30000 });
    if (stdout.replace(/\s/g, '').length > 40) return stdout;
  } catch { /* scanned PDF or no poppler: fall through to OCR */ }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ftt-'));
  try {
    await run('pdftoppm', ['-r', '200', '-png', '-f', '1', '-l', '2', file, path.join(dir, 'p')], { timeout: 60000 });
    let text = '';
    for (const f of fs.readdirSync(dir).sort()) text += (await imageText(path.join(dir, f))) + '\n';
    return text;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const iso = (y, m, d) => {
  y = Number(y); m = Number(m); d = Number(d);
  if (y < 100) y += 2000;
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2015 && y <= 2100)) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

export function findDate(text) {
  const t = text.replace(/[|]/g, ' ');
  let m;
  if ((m = t.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/))) return iso(m[1], m[2], m[3]);
  if ((m = t.match(/\b(\d{1,2})[\s-]*(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*[\s,-]*(\d{2,4})\b/i))) return iso(m[3], MONTHS[m[2].toLowerCase()], m[1]);
  if ((m = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s*(\d{1,2})(?:st|nd|rd|th)?,?\s*(\d{2,4})\b/i))) return iso(m[3], MONTHS[m[1].toLowerCase()], m[2]);
  if ((m = t.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/))) {
    // Canadian receipts mix DD/MM and MM/DD. Prefer MM/DD unless the first part can't be a month.
    const a = Number(m[1]), b = Number(m[2]);
    return a > 12 ? iso(m[3], b, a) : iso(m[3], a, b);
  }
  return null;
}

const AMT = /(?:\$\s*)?(-?\d{1,3}(?:[ ,]\d{3})*[.,]\d{2})(?!\d)/g;
const amounts = (line) => [...line.matchAll(AMT)].map((x) => Number(x[1].replace(/[ ,](?=\d{3})/g, '').replace(',', '.')));

export function findTotal(lines) {
  const want = /\b(grand\s*total|total\s*(due|paid|amount)?|amount\s*(due|paid)|balance\s*due|montant|you\s*paid|net\s*payable)\b/i;
  const skip = /\b(sub\s*-?total|savings|discount|points|tax|hst|gst)\b/i;
  let best = null;
  lines.forEach((l, i) => {
    if (want.test(l) && !skip.test(l)) {
      const a = amounts(l).concat(amounts(lines[i + 1] || '')).filter((n) => n > 0);
      if (a.length) best = a[0];
    }
  });
  if (best != null) return best;
  const all = lines.flatMap(amounts).filter((n) => n > 0 && n < 100000);
  return all.length ? Math.max(...all) : null;
}

export function findTax(lines) {
  for (const l of lines) {
    if (/\b(hst|gst|pst|qst|tax)\b/i.test(l) && !/\b(before|excl|pre-?tax|reg\.?\s*#|no\.|number)\b/i.test(l)) {
      const a = amounts(l).filter((n) => n > 0);
      if (a.length) return a[a.length - 1];
    }
  }
  return null;
}

const RULES = [
  [/t2202|tuition|enrol?ment|university|college\b/i, 'tuition', null],
  [/\b(lease|leasing)\b/i, 'car', 'Lease'],
  [/\b(parking|impark|green\s*p|precise\s*parklink)\b/i, 'car', 'Parking'],
  [/\b(petro|esso|shell|ultramar|pioneer|husky|mobil|chevron|gas\s*station|fuel|gasoline|unleaded|diesel|litres?|pump\s*\d)\b/i, 'car', 'Fuel'],
  [/\b(oil\s*change|lube|tire|tyre|brake|mechanic|auto\s*service|car\s*wash)\b/i, 'car', 'Maintenance'],
  [/\b(insurance\s*premium|auto\s*insurance)\b/i, 'car', 'Insurance'],
  [/\b(dental|dentist|dentistry|orthodont|hygien)/i, 'dental', null],
  [/\b(optometr|optical|optician|eye\s*exam|eyewear|contact\s*lens|lenses|vision\s*care)/i, 'optometry', null],
  [/\b(pharmacy|pharmacie|rx\b|prescription|drug\s*mart|shoppers|rexall|physio|chiropract|massage\s*therap|clinic|medical)/i, 'medical', null],
  [/\b(rogers|bell\s*mobility|telus|fido|koodo|freedom\s*mobile|virgin\s*plus|chatr|public\s*mobile|wireless|cell(ular)?\s*plan)\b/i, 'phone', null]
];

export function parseReceiptText(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const vendor = lines.slice(0, 6).find((l) => /[a-z]{3,}/i.test(l) && (l.match(/\d/g) || []).length < l.length / 3 && !/receipt|invoice|welcome|thank/i.test(l)) || null;
  let category = 'unknown', car_type = null;
  for (const [re, c, t] of RULES) if (re.test(text)) { category = c; car_type = t; break; }
  const litres = text.match(/(\d{1,3}[.,]\d{1,3})\s*(l|litres?|liters?)\b/i);
  let detail = null;
  if (car_type === 'Fuel' && litres) detail = `Fuel, ${litres[1].replace(',', '.')} L`;
  const months = text.match(/(\d{1,2})\s*(months?|mois)\s*(full[- ]time)?/i);
  return {
    vendor: vendor ? vendor.replace(/\s{2,}/g, ' ').slice(0, 60) : null,
    date: findDate(text),
    total: findTotal(lines),
    tax: findTax(lines),
    category,
    car_type,
    detail,
    months_full_time: category === 'tuition' && months ? Number(months[1]) : null,
    months_part_time: null
  };
}

export async function readWithTesseract(file, mime) {
  if (!(await tesseractAvailable())) throw new Error('Receipt reading is off: Tesseract is not installed on the server.');
  const text = mime === 'application/pdf' ? await pdfText(file) : await imageText(file);
  if (!text.trim()) throw new Error('No text found on the receipt. Please type the details in.');
  return parseReceiptText(text);
}
