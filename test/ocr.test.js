import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReceiptText, findDate } from '../server/ocr.js';

test('reads a fuel receipt', () => {
  const r = parseReceiptText('ESSO\n2026-12-08\n45.200 L\nSubtotal 50.00\nHST 6.50\nTOTAL 56.50');
  assert.equal(r.category, 'car'); assert.equal(r.car_type, 'Fuel');
  assert.equal(r.total, 56.5); assert.equal(r.tax, 6.5); assert.equal(r.date, '2026-12-08');
});
test('date formats', () => {
  assert.equal(findDate('08-Dec-2026'), '2026-12-08');
  assert.equal(findDate('Dec 8, 2026'), '2026-12-08');
  assert.equal(findDate('25/11/2026'), '2026-11-25');
});
